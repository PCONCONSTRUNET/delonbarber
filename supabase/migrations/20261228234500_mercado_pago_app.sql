-- Chaves da aplicação do Mercado Pago (Client ID e Client Secret).
-- Só a edge function lê. Os valores são gravados direto no banco e nunca versionados aqui.
CREATE TABLE IF NOT EXISTS public.mercadopago_app (
  singleton_key TEXT PRIMARY KEY DEFAULT 'default' CHECK (singleton_key = 'default'),
  client_id TEXT NOT NULL,
  client_secret TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.mercadopago_app ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mercadopago_app FROM anon, authenticated;
