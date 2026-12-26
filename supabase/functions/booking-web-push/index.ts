// Web Push retirado. Se conserva esta ruta inactiva para clientes antiguos.
Deno.serve((req: Request) => {
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  };
  if (req.method === "OPTIONS") return new Response(null, {status: 204, headers});
  return new Response(JSON.stringify({error: "Las notificaciones del navegador ya no están disponibles.", sent: false}), {status: 410, headers});
});
