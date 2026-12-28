-- Mercado Pago: cobrança online de agendamentos e assinaturas
-- Pode ser executada mais de uma vez. Nasce DESLIGADO: nada muda até o admin conectar e ligar.

-- ============================================================================
-- 1. Tabelas
-- ============================================================================
-- Configurações visíveis para o app (sem nenhuma chave)
CREATE TABLE IF NOT EXISTS public.mercadopago_settings (
  singleton_key TEXT PRIMARY KEY DEFAULT 'default' CHECK (singleton_key = 'default'),
  enabled BOOLEAN NOT NULL DEFAULT false,
  pix_enabled BOOLEAN NOT NULL DEFAULT true,
  card_enabled BOOLEAN NOT NULL DEFAULT true,
  max_installments INTEGER NOT NULL DEFAULT 1 CHECK (max_installments BETWEEN 1 AND 12),
  hold_minutes INTEGER NOT NULL DEFAULT 15 CHECK (hold_minutes BETWEEN 5 AND 30),
  connected BOOLEAN NOT NULL DEFAULT false,
  live_mode BOOLEAN,
  connected_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO public.mercadopago_settings (singleton_key) VALUES ('default') ON CONFLICT DO NOTHING;
ALTER TABLE public.mercadopago_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Anyone can read mercadopago settings" ON public.mercadopago_settings;
CREATE POLICY "Anyone can read mercadopago settings" ON public.mercadopago_settings FOR SELECT USING (true);
DROP POLICY IF EXISTS "Admins can update mercadopago settings" ON public.mercadopago_settings;
CREATE POLICY "Admins can update mercadopago settings" ON public.mercadopago_settings
  FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- Chaves da aplicação preenchidas no painel (o app só sabe SE existem)
ALTER TABLE public.mercadopago_settings ADD COLUMN IF NOT EXISTS app_configured BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS public.mercadopago_app (
  singleton_key TEXT PRIMARY KEY DEFAULT 'default' CHECK (singleton_key = 'default'),
  client_id TEXT NOT NULL,
  client_secret TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.mercadopago_app ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mercadopago_app FROM anon, authenticated;

-- Chaves da conta: só a edge function (service_role) lê
CREATE TABLE IF NOT EXISTS public.mercadopago_credentials (
  singleton_key TEXT PRIMARY KEY DEFAULT 'default' CHECK (singleton_key = 'default'),
  access_token TEXT NOT NULL,
  refresh_token TEXT,
  mp_user_id TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.mercadopago_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mercadopago_credentials FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.mercadopago_oauth_states (
  state TEXT PRIMARY KEY,
  user_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.mercadopago_oauth_states ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mercadopago_oauth_states FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.online_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('appointment', 'subscription')),
  appointment_id UUID REFERENCES public.appointments(id) ON DELETE SET NULL,
  client_package_id UUID REFERENCES public.client_packages(id) ON DELETE SET NULL,
  description TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('pix', 'card')),
  amount NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  -- attention: dinheiro recebido, mas o horário/plano não pôde ser liberado
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'expired', 'cancelled', 'failed', 'attention')),
  mp_payment_id TEXT,
  mp_preference_id TEXT,
  qr_code TEXT,
  qr_code_base64 TEXT,
  checkout_url TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_online_payments_user ON public.online_payments (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_online_payments_pending ON public.online_payments (expires_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_online_payments_appointment ON public.online_payments (appointment_id);
CREATE INDEX IF NOT EXISTS idx_online_payments_package ON public.online_payments (client_package_id);
ALTER TABLE public.online_payments ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON public.online_payments FROM anon, authenticated;
DROP POLICY IF EXISTS "Users can view own online payments" ON public.online_payments;
CREATE POLICY "Users can view own online payments" ON public.online_payments
  FOR SELECT TO authenticated USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'admin'));

-- Preenchido enquanto o horário/plano aguarda pagamento online
ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS payment_expires_at TIMESTAMPTZ;
ALTER TABLE public.client_packages ADD COLUMN IF NOT EXISTS payment_expires_at TIMESTAMPTZ;

-- ============================================================================
-- 2. Configurações: o admin não consegue ligar sem conectar
-- ============================================================================
CREATE OR REPLACE FUNCTION public.guard_mercadopago_settings()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    NEW.connected := OLD.connected;
    NEW.app_configured := OLD.app_configured;
    NEW.connected_at := OLD.connected_at;
    NEW.live_mode := OLD.live_mode;
  END IF;
  IF NOT NEW.connected THEN
    NEW.enabled := false;
  END IF;
  IF NEW.enabled AND NOT (NEW.pix_enabled OR NEW.card_enabled) THEN
    RAISE EXCEPTION 'NO_METHOD: Ative PIX ou cartão';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_guard_mercadopago_settings ON public.mercadopago_settings;
CREATE TRIGGER trg_guard_mercadopago_settings BEFORE UPDATE ON public.mercadopago_settings
  FOR EACH ROW EXECUTE FUNCTION public.guard_mercadopago_settings();

-- Fim da reserva quando a cobrança online está ligada; NULL quando desligada
CREATE OR REPLACE FUNCTION public.mercadopago_hold_until()
RETURNS TIMESTAMPTZ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT now() + make_interval(mins => hold_minutes)
  FROM public.mercadopago_settings
  WHERE singleton_key = 'default' AND enabled AND connected;
$$;

-- ============================================================================
-- 3. O que o cliente grava (mesmas regras de antes + espera de pagamento)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.guard_client_appointment_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(hashtext(
      'appointment:' || COALESCE(NEW.barber_id, public.get_default_barber_id())::text
      || ':' || NEW.appointment_date::text));
  END IF;

  IF v_uid IS NULL
     OR public.has_role(v_uid, 'admin')
     OR NEW.barber_id = public.get_my_barber_id()
  THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.status = 'cancelled' AND OLD.status IN ('pending', 'confirmed') THEN
      NEW := OLD;
      NEW.status := 'cancelled';
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'NOT_ALLOWED: Alteração não permitida neste agendamento';
  END IF;

  NEW.is_force_booking := false;
  NEW.status := 'confirmed';
  NEW.guest_name := NULL;
  NEW.guest_phone := NULL;
  NEW.guest_client_id := NULL;
  NEW.commission_percent_at_booking := NULL;
  NEW.reminder_1h_sent_at := NULL;
  NEW.payment_expires_at := NULL;
  NEW.total_price := GREATEST(COALESCE(NEW.total_price, 0), 0);

  IF NEW.payment_method = 'subscriber' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.client_packages cp
      WHERE cp.user_id = v_uid
        AND cp.status = 'active'
        AND cp.end_date >= NEW.appointment_date
        AND (cp.barber_id IS NULL OR NEW.barber_id IS NULL OR cp.barber_id = NEW.barber_id)
    ) THEN
      RAISE EXCEPTION 'SUBSCRIPTION_REQUIRED: Nenhuma assinatura válida para esta data';
    END IF;
    NEW.payment_status := 'paid';
  ELSE
    NEW.payment_status := 'pending';
    NEW.payment_date := NULL;
    NEW.payment_expires_at := public.mercadopago_hold_until();

    IF NEW.payment_expires_at IS NOT NULL THEN
      NEW.status := 'pending';
      -- Evita que alguém segure a agenda abrindo várias reservas sem pagar
      IF (SELECT count(*) FROM public.appointments a
          WHERE a.user_id = v_uid AND a.status = 'pending' AND a.payment_expires_at > now()) >= 2 THEN
        RAISE EXCEPTION 'PAYMENT_PENDING: Você já tem reservas aguardando pagamento';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_client_package_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_pkg public.packages%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR public.has_role(auth.uid(), 'admin') THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_pkg FROM public.packages WHERE id = NEW.package_id AND is_active = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PACKAGE_UNAVAILABLE: Pacote indisponível';
  END IF;

  NEW.start_date := timezone('America/Sao_Paulo', now())::date;
  NEW.end_date := NEW.start_date + v_pkg.duration_days;
  NEW.price_at_purchase := v_pkg.price;
  NEW.payment_expires_at := NULL;
  IF v_pkg.price > 0 THEN
    NEW.payment_expires_at := public.mercadopago_hold_until();
  END IF;
  IF NEW.payment_expires_at IS NOT NULL THEN
    NEW.status := 'pending';
  END IF;
  RETURN NEW;
END;
$$;

-- Os serviços não podem mudar depois de gerada a cobrança
CREATE OR REPLACE FUNCTION public.guard_paid_appointment_services()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT public.has_role(auth.uid(), 'admin')
     AND NOT public.is_barber()
     AND EXISTS (SELECT 1 FROM public.online_payments op WHERE op.appointment_id = NEW.appointment_id)
  THEN
    RAISE EXCEPTION 'NOT_ALLOWED: Agendamento com cobrança gerada não pode ser alterado';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_guard_paid_appointment_services ON public.appointment_services;
CREATE TRIGGER trg_guard_paid_appointment_services BEFORE INSERT ON public.appointment_services
  FOR EACH ROW EXECUTE FUNCTION public.guard_paid_appointment_services();

-- ============================================================================
-- 4. Fim da espera
-- ============================================================================
CREATE OR REPLACE FUNCTION public.clear_payment_hold()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  NEW.payment_expires_at := NULL;
  -- Encerra logo a cobrança aberta; a edge function cancela no Mercado Pago
  UPDATE public.online_payments SET expires_at = now(), updated_at = now()
  WHERE status = 'pending' AND expires_at > now()
    AND ((TG_TABLE_NAME = 'appointments' AND appointment_id = NEW.id)
      OR (TG_TABLE_NAME = 'client_packages' AND client_package_id = NEW.id));
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS b_clear_payment_hold ON public.appointments;
CREATE TRIGGER b_clear_payment_hold BEFORE UPDATE ON public.appointments FOR EACH ROW
  WHEN (OLD.payment_expires_at IS NOT NULL AND NEW.status IS DISTINCT FROM 'pending')
  EXECUTE FUNCTION public.clear_payment_hold();
DROP TRIGGER IF EXISTS b_clear_payment_hold ON public.client_packages;
CREATE TRIGGER b_clear_payment_hold BEFORE UPDATE ON public.client_packages FOR EACH ROW
  WHEN (OLD.payment_expires_at IS NOT NULL AND NEW.status IS DISTINCT FROM 'pending')
  EXECUTE FUNCTION public.clear_payment_hold();

-- Admin e barbeiro só são avisados quando o agendamento vale de verdade (pago)
DROP TRIGGER IF EXISTS on_new_appointment_notify ON public.appointments;
CREATE TRIGGER on_new_appointment_notify AFTER INSERT ON public.appointments FOR EACH ROW
  WHEN (NEW.payment_expires_at IS NULL) EXECUTE FUNCTION public.notify_admins_on_new_appointment();
DROP TRIGGER IF EXISTS on_paid_appointment_notify ON public.appointments;
CREATE TRIGGER on_paid_appointment_notify AFTER UPDATE ON public.appointments FOR EACH ROW
  WHEN (OLD.payment_expires_at IS NOT NULL AND NEW.payment_expires_at IS NULL AND NEW.status = 'confirmed')
  EXECUTE FUNCTION public.notify_admins_on_new_appointment();
DROP TRIGGER IF EXISTS trigger_push_on_new_appointment ON public.appointments;
CREATE TRIGGER trigger_push_on_new_appointment AFTER INSERT ON public.appointments FOR EACH ROW
  WHEN (NEW.payment_expires_at IS NULL) EXECUTE FUNCTION public.send_push_on_new_appointment();
DROP TRIGGER IF EXISTS trigger_push_on_paid_appointment ON public.appointments;
CREATE TRIGGER trigger_push_on_paid_appointment AFTER UPDATE ON public.appointments FOR EACH ROW
  WHEN (OLD.payment_expires_at IS NOT NULL AND NEW.payment_expires_at IS NULL AND NEW.status = 'confirmed')
  EXECUTE FUNCTION public.send_push_on_new_appointment();

-- Quem já pagou recebe o plano mesmo que a última vaga tenha acabado nesse meio-tempo
DROP TRIGGER IF EXISTS trg_enforce_subscription_limit ON public.client_packages;
CREATE TRIGGER trg_enforce_subscription_limit BEFORE INSERT OR UPDATE ON public.client_packages FOR EACH ROW
  WHEN (current_setting('app.paid_activation', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION public.enforce_subscription_limit();

-- ============================================================================
-- 5. Funções usadas apenas pela edge function "mercadopago"
-- ============================================================================
-- Valor calculado com os preços do cadastro, nunca com o que veio do navegador
CREATE OR REPLACE FUNCTION public.mercadopago_appointment_amount(p_appointment_id UUID)
RETURNS NUMERIC LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_total NUMERIC := 0;
  v_minutes INTEGER := 0;
  v_rows INTEGER := 0;
  r RECORD;
BEGIN
  FOR r IN
    SELECT s.price, s.duration_minutes, s.subscribers_only,
      EXISTS (
        SELECT 1
        FROM public.client_package_usage u
        JOIN public.client_packages cp ON cp.id = u.client_package_id
        LEFT JOIN public.package_benefits pb ON pb.package_id = cp.package_id AND pb.service_id = u.service_id
        WHERE u.appointment_id = a.id AND u.service_id = s.id
          AND cp.user_id = a.user_id AND cp.status = 'active' AND cp.end_date >= a.appointment_date
          AND (pb.quantity >= (SELECT count(*) FROM public.client_package_usage u2
                               WHERE u2.client_package_id = cp.id AND u2.service_id = s.id)
            OR EXISTS (SELECT 1 FROM public.package_cycles pc
                       WHERE pc.package_id = cp.package_id AND pc.service_id = s.id))
      ) AS covered
    FROM public.appointments a
    JOIN public.appointment_services x ON x.appointment_id = a.id
    JOIN public.services s ON s.id = x.service_id
    WHERE a.id = p_appointment_id
  LOOP
    v_rows := v_rows + 1;
    v_minutes := v_minutes + COALESCE(r.duration_minutes, 0);
    IF NOT r.covered THEN
      IF r.subscribers_only THEN
        RAISE EXCEPTION 'SUBSCRIPTION_REQUIRED: Serviço exclusivo para assinantes';
      END IF;
      v_total := v_total + COALESCE(r.price, 0);
    END IF;
  END LOOP;

  IF v_rows = 0 THEN
    RAISE EXCEPTION 'NO_SERVICES: Agendamento sem serviços';
  END IF;
  IF v_minutes > (SELECT COALESCE(total_duration, 0) FROM public.appointments WHERE id = p_appointment_id) THEN
    RAISE EXCEPTION 'INVALID_DURATION: Duração não confere com os serviços';
  END IF;
  RETURN v_total;
END;
$$;

-- Reaproveita a cobrança aberta do mesmo tipo ou cria uma nova
CREATE OR REPLACE FUNCTION public.mercadopago_prepare_payment(
  p_user_id UUID, p_kind TEXT, p_target_id UUID, p_method TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_amount NUMERIC;
  v_description TEXT;
  v_expires TIMESTAMPTZ;
  v_payment public.online_payments%ROWTYPE;
BEGIN
  IF p_kind = 'appointment' THEN
    SELECT payment_expires_at,
           'Agendamento ' || to_char(appointment_date, 'DD/MM') || ' às ' || to_char(appointment_time, 'HH24:MI')
    INTO v_expires, v_description
    FROM public.appointments
    WHERE id = p_target_id AND user_id = p_user_id AND status = 'pending' AND payment_expires_at IS NOT NULL
    FOR UPDATE;
  ELSIF p_kind = 'subscription' THEN
    SELECT cp.payment_expires_at, 'Assinatura ' || p.name, p.price
    INTO v_expires, v_description, v_amount
    FROM public.client_packages cp JOIN public.packages p ON p.id = cp.package_id
    WHERE cp.id = p_target_id AND cp.user_id = p_user_id AND cp.status = 'pending'
      AND cp.payment_expires_at IS NOT NULL
    FOR UPDATE OF cp;
  END IF;

  IF v_expires IS NULL OR v_expires <= now() + INTERVAL '30 seconds' THEN
    RAISE EXCEPTION 'PAYMENT_EXPIRED: O prazo para pagamento terminou';
  END IF;

  SELECT * INTO v_payment FROM public.online_payments
  WHERE status = 'pending' AND method = p_method AND expires_at > now()
    AND (appointment_id = p_target_id OR client_package_id = p_target_id)
    AND (qr_code IS NOT NULL OR checkout_url IS NOT NULL)
  ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN
    RETURN to_jsonb(v_payment) || jsonb_build_object('reused', true);
  END IF;

  IF p_kind = 'appointment' THEN
    v_amount := public.mercadopago_appointment_amount(p_target_id);
    UPDATE public.appointments SET total_price = v_amount WHERE id = p_target_id;
    IF v_amount <= 0 THEN
      UPDATE public.appointments SET status = 'confirmed', payment_status = 'paid', payment_date = now()
      WHERE id = p_target_id;
      RETURN jsonb_build_object('status', 'approved', 'free', true);
    END IF;
  END IF;

  INSERT INTO public.online_payments
    (user_id, kind, appointment_id, client_package_id, description, method, amount, expires_at)
  VALUES (p_user_id, p_kind,
          CASE WHEN p_kind = 'appointment' THEN p_target_id END,
          CASE WHEN p_kind = 'subscription' THEN p_target_id END,
          v_description, p_method, v_amount, v_expires)
  RETURNING * INTO v_payment;
  RETURN to_jsonb(v_payment) || jsonb_build_object('reused', false);
END;
$$;

-- Dinheiro recebido: libera o horário/plano. Retorna approved, attention ou already.
CREATE OR REPLACE FUNCTION public.mercadopago_confirm_payment(p_payment_id UUID, p_mp_payment_id TEXT)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_payment public.online_payments%ROWTYPE;
  v_apt public.appointments%ROWTYPE;
  v_cp public.client_packages%ROWTYPE;
  v_today DATE := timezone('America/Sao_Paulo', now())::date;
  v_ok BOOLEAN := false;
BEGIN
  SELECT * INTO v_payment FROM public.online_payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND OR v_payment.status IN ('approved', 'attention') THEN
    RETURN 'already';
  END IF;

  -- Marca antes de liberar, para o gatilho não tratar a cobrança como aberta
  UPDATE public.online_payments
  SET status = 'approved', mp_payment_id = p_mp_payment_id, paid_at = now(), updated_at = now()
  WHERE id = p_payment_id;

  IF v_payment.kind = 'appointment' THEN
    SELECT * INTO v_apt FROM public.appointments WHERE id = v_payment.appointment_id FOR UPDATE;
    -- 'expired': a reserva caiu por falta de pagamento, mas o pagamento chegou. Tenta recuperar o horário.
    IF FOUND AND v_apt.payment_status IS DISTINCT FROM 'paid'
       AND (v_apt.status IN ('pending', 'confirmed')
            OR (v_apt.status = 'cancelled' AND v_payment.status = 'expired'))
    THEN
      BEGIN
        UPDATE public.appointments
        SET status = 'confirmed', payment_status = 'paid', payment_date = now(),
            payment_method = v_payment.method, total_price = v_payment.amount
        WHERE id = v_apt.id;
        v_ok := true;
      EXCEPTION WHEN raise_exception THEN
        v_ok := false; -- horário já ocupado por outra pessoa
      END;
    END IF;
  ELSE
    SELECT * INTO v_cp FROM public.client_packages WHERE id = v_payment.client_package_id FOR UPDATE;
    IF FOUND AND (v_cp.status = 'pending' OR (v_cp.status = 'cancelled' AND v_payment.status = 'expired')) THEN
      PERFORM set_config('app.paid_activation', 'on', true);
      UPDATE public.client_packages
      SET status = 'active', start_date = v_today,
          end_date = v_today + (SELECT duration_days FROM public.packages WHERE id = v_cp.package_id),
          price_at_purchase = v_payment.amount
      WHERE id = v_cp.id;
      PERFORM set_config('app.paid_activation', 'off', true);
      INSERT INTO public.notifications (user_id, title, message, type)
      SELECT ur.user_id, '👑 Nova assinatura paga',
             COALESCE((SELECT name FROM public.profiles WHERE user_id = v_payment.user_id), 'Cliente')
             || ' pagou: ' || v_payment.description, 'success'
      FROM public.user_roles ur WHERE ur.role = 'admin';
      v_ok := true;
    END IF;
  END IF;

  IF v_ok THEN
    RETURN 'approved';
  END IF;

  UPDATE public.online_payments SET status = 'attention' WHERE id = p_payment_id;
  INSERT INTO public.notifications (user_id, title, message, type)
  SELECT ur.user_id, '⚠️ Pagamento precisa de atenção',
         'Você recebeu R$ ' || replace(v_payment.amount::text, '.', ',') || ' (' || v_payment.description
         || '), mas não foi possível liberar. Remarque ou devolva o valor pelo Mercado Pago.', 'warning'
  FROM public.user_roles ur WHERE ur.role = 'admin';
  RETURN 'attention';
END;
$$;

-- Encerra a cobrança e, se acabou o prazo da reserva, libera o horário/plano
CREATE OR REPLACE FUNCTION public.mercadopago_close_payment(p_payment_id UUID, p_status TEXT)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_payment public.online_payments%ROWTYPE;
BEGIN
  UPDATE public.online_payments SET status = p_status, updated_at = now()
  WHERE id = p_payment_id AND status = 'pending'
  RETURNING * INTO v_payment;
  IF NOT FOUND OR p_status <> 'expired' THEN
    RETURN;
  END IF;
  UPDATE public.appointments SET status = 'cancelled'
  WHERE id = v_payment.appointment_id AND status = 'pending' AND payment_expires_at <= now();
  UPDATE public.client_packages SET status = 'cancelled'
  WHERE id = v_payment.client_package_id AND status = 'pending' AND payment_expires_at <= now();
END;
$$;

-- Roda a cada minuto
CREATE OR REPLACE FUNCTION public.mercadopago_tick()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_key TEXT := 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImV0ZnVqbXV6d3p6aHp0dWNxYmVrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njc4MjA3NTQsImV4cCI6MjA4MzM5Njc1NH0.J0EQtBMyiVchphMa3OijiPjr7j3l44oFlMPkfXAFYo0';
BEGIN
  IF EXISTS (SELECT 1 FROM public.online_payments WHERE status = 'pending' AND expires_at <= now())
     OR EXISTS (SELECT 1 FROM public.mercadopago_credentials
                WHERE expires_at < now() + INTERVAL '15 days' AND updated_at < now() - INTERVAL '1 hour')
  THEN
    PERFORM net.http_post(
      url := 'https://etfujmuzwzzhztucqbek.supabase.co/functions/v1/mercadopago',
      headers := jsonb_build_object(
        'Content-Type', 'application/json', 'apikey', v_key, 'Authorization', 'Bearer ' || v_key,
        'x-internal-secret', (SELECT value FROM public.internal_secrets WHERE name = 'send_push')),
      body := '{"action":"tick"}'::jsonb,
      timeout_milliseconds := 20000);
  END IF;

  -- Reserva sem cobrança aberta cai no prazo; com cobrança, espera a conferência por até 10 minutos
  UPDATE public.appointments a SET status = 'cancelled'
  WHERE a.status = 'pending' AND a.payment_expires_at <= now()
    AND (a.payment_expires_at <= now() - INTERVAL '10 minutes'
      OR NOT EXISTS (SELECT 1 FROM public.online_payments op WHERE op.appointment_id = a.id AND op.status = 'pending'));
  UPDATE public.client_packages c SET status = 'cancelled'
  WHERE c.status = 'pending' AND c.payment_expires_at <= now()
    AND (c.payment_expires_at <= now() - INTERVAL '10 minutes'
      OR NOT EXISTS (SELECT 1 FROM public.online_payments op WHERE op.client_package_id = c.id AND op.status = 'pending'));

  DELETE FROM public.mercadopago_oauth_states WHERE created_at < now() - INTERVAL '1 hour';
END;
$$;

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'mercadopago_hold_until()', 'mercadopago_appointment_amount(uuid)',
    'mercadopago_prepare_payment(uuid,text,uuid,text)', 'mercadopago_confirm_payment(uuid,text)',
    'mercadopago_close_payment(uuid,text)', 'mercadopago_tick()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;

SELECT cron.unschedule(jobname) FROM cron.job WHERE jobname = 'mercadopago_tick_job';
SELECT cron.schedule('mercadopago_tick_job', '* * * * *', 'SELECT public.mercadopago_tick();');
