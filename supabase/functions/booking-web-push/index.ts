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
const subject = (/^mailto:[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/i.test(configuredSubject)
  || /^https:\/\/[a-z0-9.-]+(?:\/[^\\s]*)?$/i.test(configuredSubject))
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
function configureVapid() {
  // No registramos nunca los valores de los secretos.
  if (!url) throw new SetupError("MISSING_SUPABASE_URL", "Falta SUPABASE_URL");
  if (!serviceKey) throw new SetupError("MISSING_SUPABASE_ADMIN_KEY", "Falta clave de servidor Supabase");
  if (!cronSecret || cronSecret.length < 32)
    throw new SetupError("INVALID_CRON_SECRET", "Falta PUSH_CRON_SECRET o es demasiado corto");
  if (!publicKey || !privateKey)
    throw new SetupError("MISSING_VAPID_KEYS", "Faltan VAPID_PUBLIC_KEY o VAPID_PRIVATE_KEY");
  if (!subject.startsWith("mailto:") && !subject.startsWith("https://"))
    throw new SetupError("INVALID_VAPID_SUBJECT", "VAPID_SUBJECT no contiene correo o URL HTTPS validos");
  if (!/^[A-Za-z0-9_-]{87}$/.test(publicKey) || !/^[A-Za-z0-9_-]{43}$/.test(privateKey))
    throw new SetupError("INVALID_VAPID_FORMAT", "Las claves VAPID no tienen el formato esperado");
  try { webpush.setVapidDetails(subject, publicKey, privateKey); }
  catch (e) { throw new SetupError("INVALID_VAPID_PAIR", "El paquete Web Push rechazo las claves VAPID"); }
}
function adminDb() {
  return createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
}
function payloadFor(row: any, test: boolean) {
  const date = new Date(row.start_at).toLocaleString("es-CO", {
    timeZone: "America/Bogota", hour: "numeric", minute: "2-digit",
    day: "numeric", month: "long", hour12: true
  });
  return JSON.stringify({
    title: test ? "Prueba de notificaciones — Aaron Barber" : "Tu cita es en dos horas — Aaron Barber",
    body: test
      ? "Las notificaciones están activadas en este dispositivo. Tu cita es con " + row.barber_name + "."
      : "Tu cita con " + row.barber_name + " es hoy a las " +
        new Date(row.start_at).toLocaleTimeString("es-CO", { timeZone:"America/Bogota", hour:"numeric", minute:"2-digit",hour12:true }) +
        ". Te esperamos.",
    tag: test ? "aaron-push-test" : "aaron-reminder-" + row.subscription_id,
    url: "/aaron-barber-web/",
    timestamp: Date.now(),
  });
}
async function send(row: any, test: boolean) {
  const subscription = {
    endpoint: row.endpoint,
    keys: { p256dh: row.p256dh, auth: row.auth }
  };
  await webpush.sendNotification(subscription, payloadFor(row, test), { TTL: 1800, urgency: "high" });
}
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return response({ error: "Metodo no permitido" }, 405);
  let body: any;
  try { body = await req.json(); }
  catch { return response({ error: "JSON invalido" }, 400); }
  try {
    if (body?.action === "test") {
      if (req.headers.get("Origin") !== allowedOrigin) return response({ error: "Origen invalido" }, 403);
      const { booking_id, management_token, endpoint } = body;
      if (typeof booking_id !== "string" || typeof management_token !== "string" ||
          typeof endpoint !== "string" || endpoint.length > 1200)
        return response({ error: "Parametros invalidos" }, 400);
      configureVapid();
      const db = adminDb();
      const { data, error } = await db.rpc("claim_booking_push_test", {
        p_booking_id: booking_id, p_management_token: management_token, p_endpoint: endpoint
      });
      if (error) {
        console.error("claim_booking_push_test", error.code, error.message);
        return response({
          error: "No se pudo validar la suscripción en Supabase. Revisa los registros de la función.",
          code: "DB_TEST_ERROR", database_code: error.code || "unknown"
        }, 400);
      }
      if (!data?.length) return response({ error: "No existe suscripcion vigente o debes esperar cinco minutos antes de otra prueba" }, 429);
      try { await send(data[0], true); return response({ ok: true }); }
      catch (error: any) {
        console.error("Error Web Push prueba", error?.statusCode ?? "unknown",
          error instanceof Error ? error.message : "");
        return response({
          error: "El servicio de notificaciones rechazó el envío. Revisa los registros de Edge Functions.",
          code: "PUSH_SEND_FAILED", push_status: error?.statusCode || null
        }, 502);
      }
    }
    if (body?.action !== "dispatch") return response({ error: "Accion desconocida" }, 400);
    const provided = req.headers.get("x-cron-secret") || "";
    if (provided.length < 32 || provided !== cronSecret) return response({ error: "No autorizado" }, 401);
    configureVapid();
    const db = adminDb();
    const { data, error } = await db.rpc("claim_due_booking_push", { p_limit: 25 });
    if (error) throw error;
    let sent = 0, failed = 0, skipped = 0;
    for (const row of data || []) {
      // Revalidacion frente a cancelaciones o reagendamientos ocurridos tras reclamar.
      const { data: current, error: readError } = await db.from("bookings")
        .select("status,start_at").eq("id", row.booking_id).maybeSingle();
      if (readError || !current || current.status !== "confirmed" ||
          new Date(current.start_at).getTime() !== new Date(row.start_at).getTime()) {
        skipped++;
        await db.rpc("finish_booking_push", {
          p_subscription_id: row.subscription_id,p_start_at: row.start_at,
          p_status: "gone",p_error: "Reserva ya no vigente"
        });
        continue;
      }
      try {
        await send(row, false);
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
