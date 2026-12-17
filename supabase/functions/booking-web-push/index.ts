// Aaron Barber Job — Supabase Edge Function: web-push.
// Desplegar con --no-verify-jwt. El modo cron usa un secreto propio;
// las pruebas validan el enlace privado de una reserva y tienen limitacion de frecuencia.
// Deno Deploy / Supabase Edge Runtime soporta modulos npm y Node.js.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const env = (name: string) => Deno.env.get(name) || "";
const url = env("SUPABASE_URL");
const serviceKey = (() => {
  // Supabase mantiene la clave legacy; en proyectos nuevos tambien publica secret keys.
  const legacy = env("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  try { return JSON.parse(env("SUPABASE_SECRET_KEYS") || "{}")?.default || ""; }
  catch { return ""; }
})();
const cronSecret = env("PUSH_CRON_SECRET");
const publicKey = env("VAPID_PUBLIC_KEY");
const privateKey = env("VAPID_PRIVATE_KEY");
// Los contactos VAPID admiten mailto: o URL HTTPS. La web oficial es el respaldo
// si Secrets conserva el valor de ejemplo o está vacío.
const configuredSubject = env("VAPID_SUBJECT").trim();
const subject = (/^mailto:[^@\s]+@[^@\s]+\\.[^@\s]+$/i.test(configuredSubject)
  || /^https:\/\/[a-z0-9.-]+(?:\/[^\s]*)?$/i.test(configuredSubject))
  ? configuredSubject : "https://johansalgado129-spec.github.io/aaron-barber-web/";
const allowedOrigin = "https://johansalgado129-spec.github.io";
const headers: HeadersInit = {
  "Access-Control-Allow-Origin": allowedOrigin,
  "Access-Control-Allow-Methods": "POST,OPTIONS",
  "Access-Control-Allow-Headers": "content-type, x-cron-secret",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
class SetupError extends Error {
  constructor(public code: string, public detail: string) {
    super(detail);
    this.name = "SetupError";
  }
}
async function configureVapid() {
  if (!url) throw new SetupError("MISSING_SUPABASE_URL", "Falta SUPABASE_URL");
  if (!serviceKey) throw new SetupError("MISSING_SUPABASE_ADMIN_KEY", "Falta clave de servidor Supabase");

  // Las claves se almacenan cifradas en Supabase Vault, no en GitHub.
  // Este RPC solo permite acceso al rol service_role (nunca al navegador).
  const { data: saved, error } = await adminDb().rpc("booking_web_push_server_config");
  if (error) {
    console.error("RPC booking_web_push_server_config", error.code);
    throw new SetupError("VAULT_CONFIG_ERROR", "No se pudo leer la configuración cifrada de Vault");
  }
  const activePublic = saved?.vapid_public || publicKey;
  const activePrivate = saved?.vapid_private || privateKey;
  const activeCronSecret = saved?.cron_secret || cronSecret;
  if (!activeCronSecret || activeCronSecret.length < 32)
    throw new SetupError("INVALID_CRON_SECRET", "Falta la clave de autorización de cron");
  if (!activePublic || !activePrivate)
    throw new SetupError("MISSING_VAPID_KEYS", "Faltan claves VAPID");
  if (!/^[A-Za-z0-9_-]{87}$/.test(activePublic) || !/^[A-Za-z0-9_-]{43}$/.test(activePrivate))
    throw new SetupError("INVALID_VAPID_FORMAT", "Las claves VAPID no tienen el formato esperado");
  try { webpush.setVapidDetails(subject, activePublic, activePrivate); }
  catch { throw new SetupError("INVALID_VAPID_PAIR", "El servicio Web Push rechazó la configuración VAPID"); }
  return activeCronSecret;
}
function adminDb() {
  return createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
}
function payloadFor(row: any, kind: "test" | "confirmation" | "reminder") {
  const localDate = new Date(row.start_at);
  const date = localDate.toLocaleDateString("es-CO", {
    timeZone:"America/Bogota", day:"numeric", month:"long", year:"numeric"
  });
  const time = localDate.toLocaleTimeString("es-CO", {
    timeZone:"America/Bogota", hour:"numeric", minute:"2-digit", hour12:true
  });
  const isTest = kind === "test", isConfirmation = kind === "confirmation";
  return JSON.stringify({
    title: isTest ? "Prueba de notificaciones — Aaron Barber"
      : isConfirmation ? "Cita agendada — Aaron Barber"
      : "Recordatorio de tu cita — Aaron Barber",
    body: isTest
      ? "Las notificaciones están activadas en este dispositivo. Tu cita es con " + row.barber_name + "."
      : isConfirmation
      ? "Tu cita con " + row.barber_name + " quedó registrada para el " + date + " a las " + time + "."
      : "Tu cita con " + row.barber_name + " es hoy a las " + time + ". Te esperamos.",
    tag: isTest ? "aaron-push-test" : isConfirmation
      ? "aaron-confirm-" + row.booking_id
      : "aaron-reminder-" + row.subscription_id,
    url: "/aaron-barber-web/",
    timestamp: Date.now(),
  });
}
async function send(row: any, kind: "test" | "confirmation" | "reminder") {
  const subscription = {
    endpoint: row.endpoint,
    keys: { p256dh: row.p256dh, auth: row.auth }
  };
  await webpush.sendNotification(subscription, payloadFor(row, kind), {
    TTL: 1800, urgency: "high"
  });
}
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return response({ error: "Metodo no permitido" }, 405);
  let body: any;
  try { body = await req.json(); }
  catch { return response({ error: "JSON invalido" }, 400); }
  try {
    if (body?.action === "test" || body?.action === "confirmation") {
      // Solo se permite la suscripción del propio dispositivo y el token privado de la cita.
      if (req.headers.get("Origin") !== allowedOrigin)
        return response({ error: "Origen invalido" }, 403);
      const { booking_id, management_token, endpoint } = body;
      if (typeof booking_id !== "string" || typeof management_token !== "string" ||
          typeof endpoint !== "string" || endpoint.length > 1200)
        return response({ error: "Parametros invalidos" }, 400);
      const isConfirmation = body.action === "confirmation";
      await configureVapid();
      const db = adminDb();
      const functionName = isConfirmation
        ? "claim_booking_push_confirmation" : "claim_booking_push_test";
      const { data, error } = await db.rpc(functionName, {
        p_booking_id: booking_id, p_management_token: management_token, p_endpoint: endpoint
      });
      if (error) {
        console.error(functionName, error.code, error.message);
        return response({
          error: "No se pudo validar la suscripcion en Supabase.",
          code: "DB_PUSH_ERROR", database_code: error.code || "unknown"
        }, 400);
      }
      if (!data?.length) {
        // La confirmación se entrega una sola vez por cita y dispositivo.
        if (isConfirmation) return response({ ok: true, already_sent: true });
        return response({
          error: "No existe suscripcion vigente o debes esperar cinco minutos antes de otra prueba"
        }, 429);
      }
      try {
        await send(data[0], isConfirmation ? "confirmation" : "test");
        if (isConfirmation) {
          const { error: finishError } = await db.rpc(
            "finish_booking_push_confirmation",
            { p_subscription_id: data[0].subscription_id }
          );
          if (finishError) console.error("finish_booking_push_confirmation",finishError.code);
        }
        return response({ ok: true, sent: true });
      } catch (error: any) {
        console.error("Error Web Push", error?.statusCode ?? "unknown",
          error instanceof Error ? error.message : "");
        return response({
          error: "El servicio de notificaciones rechazo el envio.",
          code: "PUSH_SEND_FAILED", push_status: error?.statusCode || null
        }, 502);
      }
    }
    if (body?.action !== "dispatch") return response({ error: "Accion desconocida" }, 400);
    const provided = req.headers.get("x-cron-secret") || "";
    if (provided.length < 32) return response({ error: "No autorizado" }, 401);
    const activeCronSecret = await configureVapid();
    if (provided !== activeCronSecret) return response({ error: "No autorizado" }, 401);
    const db = adminDb();
    const { data, error } = await db.rpc("claim_due_booking_push", { p_limit: 25 });
    if (error) throw error;
    let sent = 0, failed = 0, skipped = 0;
    for (const row of data || []) {
      // Revalidacion frente a cancelaciones o reagendamientos ocurridos tras reclamar.
      // Validacion de la reserva mediante RPC privada.
      // El rol service_role no tiene SELECT directo sobre public.bookings en
      // este proyecto: no hay que confundir falta de permiso con cita cancelada.
      const { data: stillCurrent, error: validationError } = await db.rpc(
        "booking_push_claim_is_current",
        { p_booking_id: row.booking_id, p_start_at: row.start_at }
      );
      if (validationError) {
        failed++;
        console.error("No se pudo revalidar el recordatorio", validationError.code,
          validationError.message);
        await db.rpc("finish_booking_push", {
          p_subscription_id: row.subscription_id, p_start_at: row.start_at,
          p_status: "failed", p_error: "Error temporal al validar la reserva"
        });
        continue;
      }
      if (stillCurrent !== true) {
        skipped++;
        await db.rpc("finish_booking_push", {
          p_subscription_id: row.subscription_id, p_start_at: row.start_at,
          p_status: "gone", p_error: "La cita fue cancelada, modificada o ya comenzo"
        });
        continue;
      }
      try {
        await send(row, "reminder");
        sent++;
        await db.rpc("finish_booking_push", {
          p_subscription_id: row.subscription_id,p_start_at: row.start_at,p_status: "sent"
        });
      } catch (e: any) {
        failed++;
        const code = Number(e?.statusCode || 0);
        await db.rpc("finish_booking_push", {
          p_subscription_id: row.subscription_id,p_start_at: row.start_at,
          p_status: code === 404 || code === 410 ? "gone" : "failed",
          p_error: "HTTP " + (code || "error")
        });
      }
    }
    return response({ ok: true, processed: (data || []).length, sent, failed, skipped });
  } catch (e) {
    if (e instanceof SetupError) {
      console.error("Web Push configuración:", e.code, e.detail);
      return response({
        error: "Falta configurar Web Push en Supabase (" + e.code + ").",
        code: e.code
      }, 503);
    }
    console.error("Web Push fallo interno:", e instanceof Error ? e.message : "unknown");
    return response({
      error: "Error interno en Edge Functions. Abre booking-web-push → Logs para ver la causa.",
      code: "INTERNAL_ERROR"
    }, 500);
  }
});
