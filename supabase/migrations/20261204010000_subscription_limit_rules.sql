-- ============================================================================
-- Regras de Assinaturas VIP: limite geral de assinaturas ativas
-- Nota: 100% idempotente e seguro para executar em bloco único no SQL Editor.
-- ============================================================================

-- 1. Tabela de regras gerais de assinaturas
CREATE TABLE IF NOT EXISTS public.subscription_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  singleton_key TEXT NOT NULL UNIQUE DEFAULT 'default',
  limit_enabled BOOLEAN NOT NULL DEFAULT false,
  max_active_subscriptions INTEGER
    CHECK (max_active_subscriptions IS NULL OR max_active_subscriptions >= 1),
  full_message TEXT DEFAULT 'Sem vagas no momento',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.subscription_rules (singleton_key, limit_enabled, max_active_subscriptions, full_message)
VALUES ('default', false, 12, 'Sem vagas no momento')
ON CONFLICT (singleton_key) DO NOTHING;

DROP TRIGGER IF EXISTS update_subscription_rules_updated_at ON public.subscription_rules;
CREATE TRIGGER update_subscription_rules_updated_at
  BEFORE UPDATE ON public.subscription_rules
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- 2. RLS para subscription_rules
ALTER TABLE public.subscription_rules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Anyone can view subscription rules" ON public.subscription_rules;
CREATE POLICY "Anyone can view subscription rules" ON public.subscription_rules
  FOR SELECT USING (true);

DROP POLICY IF EXISTS "Admins can manage subscription rules" ON public.subscription_rules;
CREATE POLICY "Admins can manage subscription rules" ON public.subscription_rules
  FOR ALL USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- 3. RPC pública (sem PII) para consultar vagas ocupadas e limite vigente
CREATE OR REPLACE FUNCTION public.get_subscription_availability()
RETURNS TABLE (
  active_count INTEGER,
  limit_enabled BOOLEAN,
  max_active_subscriptions INTEGER,
  remaining_slots INTEGER,
  is_full BOOLEAN,
  full_message TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today DATE := (timezone('America/Sao_Paulo', now()))::date;
  v_active INTEGER := 0;
  v_enabled BOOLEAN := false;
  v_max INTEGER := 12;
  v_msg TEXT := 'Sem vagas no momento';
BEGIN
  SELECT COUNT(*)::INT
  INTO v_active
  FROM public.client_packages cp
  WHERE cp.status = 'active'
    AND cp.end_date >= v_today;

  SELECT
    COALESCE(sr.limit_enabled, false),
    sr.max_active_subscriptions,
    COALESCE(NULLIF(trim(sr.full_message), ''), 'Sem vagas no momento')
  INTO v_enabled, v_max, v_msg
  FROM public.subscription_rules sr
  WHERE sr.singleton_key = 'default'
  LIMIT 1;

  active_count := v_active;
  limit_enabled := COALESCE(v_enabled, false);
  max_active_subscriptions := v_max;
  IF limit_enabled AND max_active_subscriptions IS NOT NULL THEN
    remaining_slots := GREATEST(0, max_active_subscriptions - active_count);
    is_full := active_count >= max_active_subscriptions;
  ELSE
    remaining_slots := NULL;
    is_full := false;
  END IF;
  full_message := v_msg;
  RETURN NEXT;
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_subscription_availability() TO anon, authenticated;

-- 4. Trigger BEFORE INSERT OR UPDATE em client_packages para garantir limite atômico no banco
CREATE OR REPLACE FUNCTION public.enforce_subscription_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today DATE := (timezone('America/Sao_Paulo', now()))::date;
  v_enabled BOOLEAN := false;
  v_max INTEGER := NULL;
  v_active INTEGER := 0;
BEGIN
  -- Só valida quando a assinatura estiver ativa e vigente
  IF NEW.status <> 'active' OR NEW.end_date < v_today THEN
    RETURN NEW;
  END IF;

  -- Em UPDATE: se já estava ativa e vigente antes, não ocupa uma nova vaga
  IF TG_OP = 'UPDATE' AND OLD.status = 'active' AND OLD.end_date >= v_today THEN
    RETURN NEW;
  END IF;

  -- Lock transacional para evitar condição de corrida na última vaga
  PERFORM pg_advisory_xact_lock(hashtext('client_packages_active_limit'));

  SELECT COALESCE(sr.limit_enabled, false), sr.max_active_subscriptions
  INTO v_enabled, v_max
  FROM public.subscription_rules sr
  WHERE sr.singleton_key = 'default'
  LIMIT 1;

  IF COALESCE(v_enabled, false) IS TRUE AND v_max IS NOT NULL THEN
    SELECT COUNT(*)::INT
    INTO v_active
    FROM public.client_packages cp
    WHERE cp.status = 'active'
      AND cp.end_date >= v_today
      AND cp.id IS DISTINCT FROM NEW.id;

    IF v_active >= v_max THEN
      RAISE EXCEPTION 'SUBSCRIPTION_LIMIT_REACHED: Sem vagas no momento (limite de % assinaturas ativas atingido)', v_max;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_subscription_limit ON public.client_packages;
CREATE TRIGGER trg_enforce_subscription_limit
  BEFORE INSERT OR UPDATE ON public.client_packages
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_subscription_limit();
