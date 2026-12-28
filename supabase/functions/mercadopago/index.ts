// Mercado Pago: conexão da conta (OAuth), cobranças, webhook e conferência automática.
// As chaves da aplicação (Client ID e Client Secret) são preenchidas no painel admin.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const SITE_URL = "https://delonbarber.com";
const MP_API = "https://api.mercadopago.com";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
// Precisa ser idêntica à cadastrada no painel do Mercado Pago
const FUNCTION_URL = `${SUPABASE_URL}/functions/v1/mercadopago`;
const PROCESSING_GRACE_MS = 60_000;

const db = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

interface Payment {
  id: string;
  user_id: string;
  kind: "appointment" | "subscription";
  description: string;
  method: "pix" | "card";
  amount: number;
  status: string;
  mp_payment_id: string | null;
  mp_preference_id: string | null;
  qr_code: string | null;
  qr_code_base64: string | null;
  checkout_url: string | null;
  expires_at: string;
}

interface MpPayment {
  id: number;
  status: string;
  external_reference?: string;
  transaction_amount?: number;
  currency_id?: string;
  point_of_interaction?: { transaction_data?: { qr_code?: string; qr_code_base64?: string } };
}

class UserError extends Error {}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw error;
  return data as T;
}

// ─── Conta conectada ────────────────────────────────────────────────────────

async function getApp(): Promise<{ client_id: string; client_secret: string }> {
  const { data, error } = await db.from("mercadopago_app").select("client_id, client_secret").maybeSingle();
  if (error) throw error;
  if (!data) throw new UserError("Preencha primeiro o Client ID e o Client Secret");
  return { client_id: data.client_id, client_secret: data.client_secret };
}

async function requestToken(body: Record<string, string>) {
  const { client_id, client_secret } = await getApp();
  const resp = await fetch(`${MP_API}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ client_id, client_secret, ...body }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.access_token) {
    console.error("oauth/token falhou", resp.status, data?.error, data?.message);
    throw new Error("O Mercado Pago recusou a conexão");
  }
  return data;
}

async function saveCredentials(token: Record<string, unknown>) {
  const { error } = await db.from("mercadopago_credentials").upsert({
    singleton_key: "default",
    access_token: token.access_token,
    refresh_token: token.refresh_token ?? null,
    mp_user_id: token.user_id != null ? String(token.user_id) : null,
    expires_at: new Date(Date.now() + Number(token.expires_in ?? 15552000) * 1000).toISOString(),
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;
}

async function getAccessToken(): Promise<string> {
  const { data: cred, error } = await db.from("mercadopago_credentials").select("*").maybeSingle();
  if (error) throw error;
  if (!cred) throw new UserError("Mercado Pago não está conectado");

  const remaining = new Date(cred.expires_at).getTime() - Date.now();
  if (remaining < 15 * 86_400_000 && cred.refresh_token) {
    try {
      const token = await requestToken({ grant_type: "refresh_token", refresh_token: cred.refresh_token });
      await saveCredentials(token);
      return String(token.access_token);
    } catch (e) {
      console.error("renovação da chave falhou", String(e));
      await db.from("mercadopago_credentials").update({ updated_at: new Date().toISOString() }).eq("singleton_key", "default");
      if (remaining <= 0) throw new UserError("A conexão com o Mercado Pago venceu. Conecte novamente");
    }
  }
  return cred.access_token;
}

async function mp<T>(path: string, init: { method?: string; body?: unknown; idempotencyKey?: string } = {}): Promise<T> {
  const token = await getAccessToken();
  const resp = await fetch(`${MP_API}${path}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init.idempotencyKey ? { "X-Idempotency-Key": init.idempotencyKey } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    console.error("Mercado Pago", init.method ?? "GET", path.split("?")[0], resp.status, data?.message, JSON.stringify(data?.cause ?? ""));
    throw new Error(`Mercado Pago respondeu ${resp.status}`);
  }
  return data as T;
}

// ─── Cobranças ──────────────────────────────────────────────────────────────

async function loadPayment(id: string): Promise<Payment | null> {
  const { data, error } = await db.from("online_payments").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return data as Payment | null;
}

function publicView(p: Payment) {
  const { id, kind, description, method, amount, status, qr_code, qr_code_base64, checkout_url, expires_at } = p;
  return { id, kind, description, method, amount: Number(amount), status, qr_code, qr_code_base64, checkout_url, expires_at };
}

/** Data ISO com fuso explícito, formato exigido pelo Mercado Pago */
function mpDate(ms: number): string {
  return new Date(ms - 3 * 3_600_000).toISOString().replace("Z", "-03:00");
}

async function issueCharge(payment: Payment, email: string): Promise<Payment> {
  let patch: Record<string, unknown>;
  const amount = Number(payment.amount);

  if (payment.method === "pix") {
    const created = await mp<MpPayment>("/v1/payments", {
      method: "POST",
      idempotencyKey: payment.id,
      body: {
        transaction_amount: amount,
        description: payment.description,
        payment_method_id: "pix",
        external_reference: payment.id,
        notification_url: FUNCTION_URL,
        // O PIX do Mercado Pago exige no mínimo 30 min; o cancelamento no fim da reserva é feito por nós.
        date_of_expiration: mpDate(Date.now() + 31 * 60_000),
        payer: { email },
      },
    });
    const qr = created.point_of_interaction?.transaction_data;
    if (!qr?.qr_code) throw new Error("O Mercado Pago não devolveu o código PIX");
    patch = { mp_payment_id: String(created.id), qr_code: qr.qr_code, qr_code_base64: qr.qr_code_base64 ?? null };
  } else {
    const { data: settings } = await db.from("mercadopago_settings").select("max_installments").single();
    const back = `${SITE_URL}/historico?pagamento=${payment.id}`;
    const pref = await mp<{ id: string; init_point: string }>("/checkout/preferences", {
      method: "POST",
      idempotencyKey: payment.id,
      body: {
        items: [{ id: payment.id, title: payment.description, quantity: 1, currency_id: "BRL", unit_price: amount }],
        payer: { email },
        external_reference: payment.id,
        notification_url: FUNCTION_URL,
        back_urls: { success: back, pending: back, failure: back },
        auto_return: "approved",
        // Aprova ou recusa na hora: a reserva não pode ficar em análise
        binary_mode: true,
        payment_methods: {
          excluded_payment_types: [{ id: "ticket" }, { id: "atm" }, { id: "bank_transfer" }],
          installments: settings?.max_installments ?? 1,
        },
        expires: true,
        expiration_date_to: mpDate(new Date(payment.expires_at).getTime()),
      },
    });
    patch = { mp_preference_id: pref.id, checkout_url: pref.init_point };
  }

  const { data, error } = await db.from("online_payments").update(patch).eq("id", payment.id).select().single();
  if (error) throw error;
  return data as Payment;
}

async function findMpPayment(p: Payment): Promise<MpPayment | null> {
  if (p.mp_payment_id) return await mp<MpPayment>(`/v1/payments/${p.mp_payment_id}`);
  const found = await mp<{ results?: MpPayment[] }>(
    `/v1/payments/search?external_reference=${encodeURIComponent(p.id)}&sort=date_created&criteria=desc`,
  );
  const results = found.results ?? [];
  return results.find((r) => r.status === "approved") ?? results[0] ?? null;
}

async function confirmIfPaid(p: Payment, remote: MpPayment | null): Promise<boolean> {
  if (!remote || remote.status !== "approved" || remote.external_reference !== p.id) return false;
  if (Number(remote.transaction_amount) + 0.001 < Number(p.amount) || (remote.currency_id && remote.currency_id !== "BRL")) {
    console.error("valor divergente", p.id, remote.transaction_amount, p.amount);
    return false;
  }
  const result = await rpc<string>("mercadopago_confirm_payment", { p_payment_id: p.id, p_mp_payment_id: String(remote.id) });
  if (result !== "already") await notifyPaid(p, result === "approved");
  return true;
}

/** Consulta o Mercado Pago e aplica o resultado. Também encerra a cobrança vencida. */
async function sync(p: Payment): Promise<Payment> {
  if (p.status === "approved" || p.status === "attention") return p;
  if (await confirmIfPaid(p, await findMpPayment(p))) return (await loadPayment(p.id))!;

  const overdue = Date.now() - new Date(p.expires_at).getTime();
  if (p.status !== "pending" || overdue < 0) return p;

  if (p.method === "pix" && p.mp_payment_id) {
    // Só libera o horário depois que o PIX não puder mais ser pago
    try {
      await mp(`/v1/payments/${p.mp_payment_id}`, { method: "PUT", body: { status: "cancelled" }, idempotencyKey: `${p.id}-cancel` });
    } catch {
      /* pode ter sido pago ou encerrado agora mesmo: a consulta abaixo decide */
    }
    const remote = await findMpPayment(p);
    if (await confirmIfPaid(p, remote)) return (await loadPayment(p.id))!;
    if (!remote || !["cancelled", "rejected", "expired"].includes(remote.status)) return p;
  } else if (overdue < PROCESSING_GRACE_MS) {
    return p; // cartão pode estar terminando de processar
  }
  await rpc("mercadopago_close_payment", { p_payment_id: p.id, p_status: "expired" });
  return (await loadPayment(p.id))!;
}

async function notifyPaid(p: Payment, released: boolean) {
  try {
    const { data: s } = await db
      .from("push_notification_settings")
      .select("client_enabled, client_payment_confirmed")
      .eq("singleton_key", "default")
      .maybeSingle();
    if (s && (!s.client_enabled || !s.client_payment_confirmed)) return;
    const { data: secret } = await db.from("internal_secrets").select("value").eq("name", "send_push").single();
    const anon = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    await fetch(`${SUPABASE_URL}/functions/v1/send-push`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: anon,
        Authorization: `Bearer ${anon}`,
        "x-internal-secret": secret!.value,
      },
      body: JSON.stringify({
        role: "cliente",
        user_id: p.user_id,
        title: released ? "✅ Pagamento confirmado" : "💳 Pagamento recebido",
        message: released
          ? `${p.description}: tudo certo!`
          : `${p.description}: recebemos seu pagamento e a barbearia vai falar com você.`,
        url: "/historico",
      }),
    });
  } catch (e) {
    console.error("push de pagamento falhou", String(e));
  }
}

// ─── Entradas ───────────────────────────────────────────────────────────────

async function oauthCallback(url: URL): Promise<Response> {
  const back = (result: string) =>
    new Response(null, { status: 302, headers: { Location: `${SITE_URL}/admin/mercado-pago?conexao=${result}` } });
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) return back("cancelada");

  // Uso único: apaga ao ler
  const { data: saved } = await db.from("mercadopago_oauth_states").delete().eq("state", state).select().maybeSingle();
  if (!saved || Date.now() - new Date(saved.created_at).getTime() > 15 * 60_000) return back("expirada");

  try {
    const token = await requestToken({ grant_type: "authorization_code", code, redirect_uri: FUNCTION_URL });
    await saveCredentials(token);
    const { error } = await db
      .from("mercadopago_settings")
      .update({ connected: true, connected_at: new Date().toISOString(), live_mode: token.live_mode ?? null })
      .eq("singleton_key", "default");
    if (error) throw error;
    return back("ok");
  } catch (e) {
    console.error("callback OAuth:", String(e));
    return back("erro");
  }
}

/** O aviso só diz QUAL pagamento olhar; o resultado vem sempre da API do Mercado Pago. */
async function webhook(url: URL, body: Record<string, any>): Promise<Response> {
  const topic = body?.type ?? url.searchParams.get("type") ?? url.searchParams.get("topic");
  const id = String(body?.data?.id ?? url.searchParams.get("data.id") ?? url.searchParams.get("id") ?? "");
  if (topic !== "payment" || !/^\d+$/.test(id)) return json({ ok: true });

  const remote = await mp<MpPayment>(`/v1/payments/${id}`).catch(() => null);
  const ref = remote?.external_reference ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(ref)) return json({ ok: true });
  const payment = await loadPayment(ref);
  if (payment && !["approved", "attention"].includes(payment.status)) await confirmIfPaid(payment, remote);
  return json({ ok: true });
}

async function tick(): Promise<Response> {
  const { data } = await db
    .from("online_payments")
    .select("*")
    .eq("status", "pending")
    .lte("expires_at", new Date().toISOString())
    .order("expires_at")
    .limit(20);
  for (const p of (data ?? []) as Payment[]) {
    await sync(p).catch((e) => console.error("tick", p.id, String(e)));
  }
  if (!data?.length) await getAccessToken().catch((e) => console.error("tick token", String(e)));
  return json({ ok: true, checked: data?.length ?? 0 });
}

async function createCharge(user: { id: string; email?: string }, body: Record<string, any>): Promise<Response> {
  const { kind, target_id, method } = body;
  if (!["appointment", "subscription"].includes(kind) || !["pix", "card"].includes(method) || typeof target_id !== "string") {
    throw new UserError("Pedido inválido");
  }
  const { data: s } = await db.from("mercadopago_settings").select("*").single();
  if (!s?.enabled || !s.connected) throw new UserError("Pagamento online indisponível no momento");
  if (method === "pix" ? !s.pix_enabled : !s.card_enabled) throw new UserError("Forma de pagamento indisponível");

  // Trocou de forma: confere se a anterior já foi paga antes de gerar outra
  const { data: open } = await db
    .from("online_payments")
    .select("*")
    .eq("user_id", user.id)
    .eq(kind === "appointment" ? "appointment_id" : "client_package_id", target_id)
    .eq("status", "pending")
    .neq("method", method);
  for (const other of (open ?? []) as Payment[]) {
    const current = await sync(other);
    if (current.status !== "pending") return json({ payment: publicView(current) });
    if (other.mp_payment_id) {
      await mp(`/v1/payments/${other.mp_payment_id}`, { method: "PUT", body: { status: "cancelled" }, idempotencyKey: `${other.id}-cancel` });
    } else if (other.mp_preference_id) {
      await mp(`/checkout/preferences/${other.mp_preference_id}`, {
        method: "PUT",
        body: { expires: true, expiration_date_to: mpDate(Date.now()) },
      });
    }
    await rpc("mercadopago_close_payment", { p_payment_id: other.id, p_status: "cancelled" });
  }

  const prepared = await rpc<Payment & { reused?: boolean; free?: boolean }>("mercadopago_prepare_payment", {
    p_user_id: user.id,
    p_kind: kind,
    p_target_id: target_id,
    p_method: method,
  });
  if (prepared.free) return json({ payment: { status: "approved", free: true } });
  if (prepared.reused) return json({ payment: publicView(prepared) });

  try {
    return json({ payment: publicView(await issueCharge(prepared, user.email || "cliente@delonbarber.com")) });
  } catch (e) {
    await rpc("mercadopago_close_payment", { p_payment_id: prepared.id, p_status: "failed" });
    throw e;
  }
}

const DB_MESSAGES: Record<string, string> = {
  PAYMENT_EXPIRED: "O prazo para pagamento terminou. Faça um novo pedido.",
  SUBSCRIPTION_REQUIRED: "Este serviço é exclusivo para assinantes.",
  NO_SERVICES: "Não foi possível calcular o valor. Agende novamente.",
  INVALID_DURATION: "Não foi possível calcular o valor. Agende novamente.",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  const url = new URL(req.url);

  try {
    if (req.method === "GET") return await oauthCallback(url);

    const body = await req.json().catch(() => ({}));
    if (!body.action) return await webhook(url, body);

    if (body.action === "tick") {
      const { data: secret } = await db.from("internal_secrets").select("value").eq("name", "send_push").maybeSingle();
      if (!secret?.value || req.headers.get("x-internal-secret") !== secret.value) return json({ error: "Não autorizado" }, 401);
      return await tick();
    }

    const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: auth } = await db.auth.getUser(jwt);
    const user = auth?.user;
    if (!user) return json({ error: "Entre na sua conta para continuar" }, 401);

    if (body.action === "create") return await createCharge(user, body);

    if (body.action === "status") {
      const payment = await loadPayment(String(body.payment_id ?? ""));
      if (!payment || payment.user_id !== user.id) return json({ error: "Pagamento não encontrado" }, 404);
      // Se o Mercado Pago oscilar, devolve o último estado conhecido e o app tenta de novo
      const current = await sync(payment).catch(() => payment);
      return json({ payment: publicView(current) });
    }

    if (["save_app", "connect", "disconnect"].includes(body.action)) {
      if (!(await rpc<boolean>("has_role", { _user_id: user.id, _role: "admin" }))) return json({ error: "Acesso negado" }, 403);

      if (body.action === "save_app") {
        const client_id = String(body.client_id ?? "").trim();
        const client_secret = String(body.client_secret ?? "").trim();
        if (!/^\d{6,30}$/.test(client_id)) throw new UserError("O Client ID tem só números. Confira e cole de novo");
        if (!/^[A-Za-z0-9_-]{16,200}$/.test(client_secret)) throw new UserError("Client Secret inválido. Confira e cole de novo");
        const { error } = await db.from("mercadopago_app").upsert({
          singleton_key: "default", client_id, client_secret, updated_at: new Date().toISOString(),
        });
        if (error) throw error;
        const { error: flagError } = await db
          .from("mercadopago_settings").update({ app_configured: true }).eq("singleton_key", "default");
        if (flagError) throw flagError;
        return json({ ok: true });
      }

      if (body.action === "disconnect") {
        const { error } = await db
          .from("mercadopago_settings")
          .update({ enabled: false, connected: false, connected_at: null, live_mode: null })
          .eq("singleton_key", "default");
        if (error) throw error;
        // Mantém a chave enquanto houver cobrança aberta, para não perder um pagamento em andamento
        const { count } = await db.from("online_payments").select("id", { count: "exact", head: true }).eq("status", "pending");
        if (count) throw new UserError("Cobrança online desligada. Há pagamentos em andamento: desconecte de novo em alguns minutos");
        await db.from("mercadopago_credentials").delete().eq("singleton_key", "default");
        return json({ ok: true });
      }

      const { client_id } = await getApp();
      const state = crypto.randomUUID() + crypto.randomUUID();
      const { error } = await db.from("mercadopago_oauth_states").insert({ state, user_id: user.id });
      if (error) throw error;
      const params = new URLSearchParams({
        client_id, response_type: "code", platform_id: "mp", state, redirect_uri: FUNCTION_URL,
      });
      return json({ url: `https://auth.mercadopago.com/authorization?${params}` });
    }

    return json({ error: "Ação inválida" }, 400);
  } catch (e) {
    const message = String((e as { message?: string })?.message ?? e);
    const known = Object.keys(DB_MESSAGES).find((k) => message.includes(k));
    if (e instanceof UserError || known) return json({ error: known ? DB_MESSAGES[known] : message }, 400);
    console.error("mercadopago:", message);
    return json({ error: "Não foi possível falar com o Mercado Pago. Tente novamente." }, 502);
  }
});
