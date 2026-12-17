// Aaron Barber Job — Supabase Edge Function: web-push.
// Desplegar con --no-verify-jwt. El modo cron usa un secreto propio;
// las pruebas validan el enlace privado de una reserva y tienen limitacion de frecuencia.
// Deno Deploy / Supabase Edge Runtime soporta modulos npm y Node.js.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const env = (name: string) => Deno.env.get(name) || "";
const url = env("SUPABASE_URL");
const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
const cronSecret = env("PUSH_CRON_SECRET");
const publicKey = env("VAPID_PUBLIC_KEY");
const privateKey = env("VAPID_PRIVATE_KEY");
const subject = env("VAPID_SUBJECT");
const allowedOrigin = "https://johansalgado129-spec.github.io";
const headers: HeadersInit = {
  "Access-Control-Allow-Origin": allowedOrigin,
  "Access-Control-Allow-Methods": "POST,OPTIONS",
  "Access-Control-Allow-Headers": "content-type, x-cron-secret",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
function configureVapid() {
  if (!url || !serviceKey || !cronSecret || !publicKey || !privateKey || !subject.startsWith("mailto:"))
    throw new Error("Faltan secretos de Web Push en Supabase");
  webpush.setVapidDetails(subject, publicKey, privateKey);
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
    configureVapid();
    if (body?.action === "test") {
      if (req.headers.get("Origin") !== allowedOrigin) return response({ error: "Origen invalido" }, 403);
      const { booking_id, management_token, endpoint } = body;
      if (typeof booking_id !== "string" || typeof management_token !== "string" ||
          typeof endpoint !== "string" || endpoint.length > 1200)
        return response({ error: "Parametros invalidos" }, 400);
      const { data, error } = await db.rpc("claim_booking_push_test", {
        p_booking_id: booking_id, p_management_token: management_token, p_endpoint: endpoint
      });
      if (error) {
        console.error("claim_booking_push_test", error.code);
        return response({ error: "No se pudo validar la suscripcion" }, 400);
      }
      if (!data?.length) return response({ error: "No existe suscripcion vigente o debes esperar cinco minutos antes de otra prueba" }, 429);
      try { await send(data[0], true); return response({ ok: true }); }
      catch (error: any) { console.error("Error Web Push prueba", error?.statusCode ?? "unknown"); return response({ error: "El servicio push no pudo aceptar la prueba" }, 502); }
    }
    if (body?.action !== "dispatch") return response({ error: "Accion desconocida" }, 400);
    const provided = req.headers.get("x-cron-secret") || "";
    if (provided.length < 32 || provided !== cronSecret) return response({ error: "No autorizado" }, 401);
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
    console.error("web push function error", e instanceof Error ? e.message : "unknown");
    return response({ error: "Fallo interno" }, 500);
  }
});
