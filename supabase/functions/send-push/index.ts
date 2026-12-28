import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const SITE_URL = "https://delonbarber.com";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

interface PushRequest {
  role: "admin" | "cliente" | "barber";
  user_id?: string;
  title: string;
  message: string;
  url?: string;
  data?: Record<string, unknown>;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const APP_ID = Deno.env.get("ONESIGNAL_APP_ID");
    const REST_KEY = Deno.env.get("ONESIGNAL_REST_API_KEY");
    if (!APP_ID || !REST_KEY) {
      return new Response(
        JSON.stringify({ error: "OneSignal não configurado" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const body = (await req.json()) as PushRequest;
    if (!body.role || !body.title || !body.message) {
      return new Response(
        JSON.stringify({ error: "role, title e message são obrigatórios" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    // Quem está chamando? Banco (segredo interno), admin, barbeiro ou cliente logado.
    const internalSecret = req.headers.get("x-internal-secret");
    let trusted = false;
    if (internalSecret) {
      const { data: secret } = await supabase
        .from("internal_secrets")
        .select("value")
        .eq("name", "send_push")
        .maybeSingle();
      trusted = Boolean(secret?.value) && secret!.value === internalSecret;
    }

    if (!trusted) {
      const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
      const { data: auth } = await supabase.auth.getUser(jwt);
      const callerId = auth?.user?.id;
      if (!callerId) return json({ error: "Não autorizado" }, 401);

      const { data: isAdmin } = await supabase.rpc("has_role", { _user_id: callerId, _role: "admin" });
      if (!isAdmin) {
        const { data: isBarber } = await supabase.rpc("is_barber", { _user_id: callerId });
        // Sem user_id o envio vai para TODOS daquele perfil: só permitido para avisar os admins.
        const allowed =
          body.role === "admin" ||
          (body.role === "barber" && Boolean(body.user_id)) ||
          (body.role === "cliente" && Boolean(body.user_id) && (isBarber || body.user_id === callerId));
        if (!allowed) return json({ error: "Sem permissão para este envio" }, 403);

        // Não-admins só podem apontar para páginas do próprio site.
        if (body.url) {
          const target = new URL(body.url, SITE_URL);
          body.url = target.pathname + target.search;
        }
        body.title = body.title.slice(0, 80);
        body.message = body.message.slice(0, 240);
      }
    }

    let playerIds: string[] = [];

    if (body.user_id) {
      const { data: subs, error: subsErr } = await supabase
        .from("push_subscriptions")
        .select("player_id")
        .eq("ativo", true)
        .eq("role", body.role)
        .eq("user_id", body.user_id);
      if (subsErr) throw subsErr;
      playerIds = (subs ?? []).map((s) => String(s.player_id).trim()).filter(Boolean);

      // Fallback de dispositivos órfãos (user_id NULL) apenas para admin;
      // barbeiros e clientes sempre recebem apenas nos dispositivos vinculados ao seu user_id.
      if (playerIds.length === 0 && body.role === "admin") {
        const { data: orphans } = await supabase
          .from("push_subscriptions")
          .select("player_id")
          .eq("ativo", true)
          .eq("role", body.role)
          .is("user_id", null);
        playerIds = (orphans ?? []).map((s) => String(s.player_id).trim()).filter(Boolean);
      }
    } else {
      const { data: subs, error: subsErr } = await supabase
        .from("push_subscriptions")
        .select("player_id")
        .eq("ativo", true)
        .eq("role", body.role);
      if (subsErr) throw subsErr;
      playerIds = (subs ?? []).map((s) => String(s.player_id).trim()).filter(Boolean);
    }

    const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    playerIds = playerIds.filter((id) => UUID_REGEX.test(id));

    if (playerIds.length === 0) {
      return new Response(
        JSON.stringify({ ok: true, sent: 0, reason: "Nenhum dispositivo inscrito" }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const normalizedUrl =
      body.url && body.url.startsWith("/")
        ? `${SITE_URL}${body.url}`
        : body.url;

    const payload = {
      app_id: APP_ID,
      include_subscription_ids: [...new Set(playerIds)],
      headings: { en: body.title, pt: body.title },
      contents: { en: body.message, pt: body.message },
      ...(normalizedUrl ? { url: normalizedUrl } : {}),
      data: body.data ?? {},
    };

    const resp = await fetch("https://onesignal.com/api/v1/notifications", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Basic ${REST_KEY}`,
      },
      body: JSON.stringify(payload),
    });

    const result = await resp.json();

    const invalidIds = result.errors?.invalid_player_ids ?? result.errors?.invalid_subscription_ids ?? [];
    if (invalidIds.length) {
      await supabase
        .from("push_subscriptions")
        .update({ ativo: false })
        .in("player_id", invalidIds);
    }

    return new Response(
      JSON.stringify({ ok: resp.ok, sent: [...new Set(playerIds)].length, result }),
      { status: resp.ok ? 200 : 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (e) {
    console.error("send-push error:", e);
    return new Response(
      JSON.stringify({ error: String(e) }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
