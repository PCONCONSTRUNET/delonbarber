-- Correções de segurança e de agenda (varredura de 28/12/2026)
-- Pode ser executada mais de uma vez.
-- Ordem de publicação: 1) esta migration, 2) edge functions, 3) site.

-- ============================================================================
-- 1. Conclusão automática no fuso de Brasília
--    Antes comparava com CURRENT_TIME (UTC): concluía, marcava como pago e
--    liberava o horário até 3h antes do atendimento.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.auto_complete_appointments()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  completed_count integer;
BEGIN
  UPDATE public.appointments
  SET status = 'completed',
      payment_status = 'paid',
      payment_date = COALESCE(payment_date, now()),
      updated_at = now()
  WHERE status = 'confirmed'
    AND (appointment_date + appointment_time)
        + make_interval(mins => COALESCE(total_duration, 30))
        <= timezone('America/Sao_Paulo', now());

  GET DIAGNOSTICS completed_count = ROW_COUNT;
  RETURN completed_count;
END;
$$;

-- ============================================================================
-- 2. Fidelidade e estatísticas contavam em dobro (dois gatilhos iguais)
-- ============================================================================
DROP TRIGGER IF EXISTS on_appointment_complete_loyalty ON public.appointments;
DROP TRIGGER IF EXISTS on_appointment_completed_add_loyalty_visit ON public.appointments;
CREATE TRIGGER on_appointment_completed_add_loyalty_visit
  AFTER UPDATE ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.add_loyalty_visit_on_completion();

DROP TRIGGER IF EXISTS on_appointment_complete_guest_stats ON public.appointments;
DROP TRIGGER IF EXISTS on_appointment_completed_update_guest_stats ON public.appointments;
CREATE TRIGGER on_appointment_completed_update_guest_stats
  AFTER UPDATE ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.update_guest_client_stats();

CREATE OR REPLACE FUNCTION public.add_loyalty_visit_on_completion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Atendimento de convidado usa o user_id de quem cadastrou (admin/barbeiro): não pontua.
  IF NEW.guest_client_id IS NOT NULL OR NULLIF(trim(COALESCE(NEW.guest_name, '')), '') IS NOT NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed' THEN
    INSERT INTO public.loyalty_progress (user_id, program_id, visits_count, last_visit_at)
    SELECT NEW.user_id, lp.id, 1, now()
    FROM public.loyalty_program lp
    WHERE lp.is_active = true
    ON CONFLICT (user_id, program_id) DO UPDATE SET
      visits_count = loyalty_progress.visits_count + 1,
      last_visit_at = now(),
      updated_at = now();
  END IF;

  RETURN NEW;
END;
$$;

-- ============================================================================
-- 3. Plano sequencial: no máximo UM avanço por semana
--    Antes o job diário inseria um "pulo" por dia, inclusive para quem usou o
--    plano ou acabou de assinar.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.advance_sequential_cycles()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cp          RECORD;
  v_usage_count INTEGER;
  v_service_id  UUID;
  v_week_start  DATE := date_trunc('week', timezone('America/Sao_Paulo', now()))::date - 7;
  v_week_end    DATE := date_trunc('week', timezone('America/Sao_Paulo', now()))::date - 1;
BEGIN
  FOR v_cp IN
    SELECT cp.id, cp.package_id
    FROM public.client_packages cp
    JOIN public.packages p ON p.id = cp.package_id
    WHERE cp.status = 'active'
      AND cp.end_date >= timezone('America/Sao_Paulo', now())::date
      AND cp.start_date <= v_week_start
      AND p.type = 'sequential'
      -- Qualquer registro na semana (uso ou pulo) encerra o assunto daquela semana
      AND NOT EXISTS (
        SELECT 1 FROM public.client_package_usage u
        WHERE u.client_package_id = cp.id
          AND (u.used_at AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN v_week_start AND v_week_end
      )
  LOOP
    SELECT COUNT(DISTINCT appointment_id) + COUNT(*) FILTER (WHERE appointment_id IS NULL)
    INTO v_usage_count
    FROM public.client_package_usage
    WHERE client_package_id = v_cp.id;

    v_service_id := NULL;
    SELECT g.service_id INTO v_service_id
    FROM (
      SELECT (array_agg(service_id ORDER BY service_id))[1] AS service_id,
             row_number() OVER (ORDER BY sequence_order) - 1 AS idx,
             count(*) OVER () AS total
      FROM public.package_cycles
      WHERE package_id = v_cp.package_id
      GROUP BY sequence_order
    ) g
    WHERE g.idx = v_usage_count % g.total;

    -- Uma única linha por pulo: o app conta cada linha sem agendamento como 1 ciclo
    IF v_service_id IS NOT NULL THEN
      INSERT INTO public.client_package_usage (client_package_id, service_id, appointment_id, used_at)
      VALUES (v_cp.id, v_service_id, NULL,
              (v_week_end + TIME '12:00') AT TIME ZONE 'America/Sao_Paulo');
    END IF;
  END LOOP;
END;
$$;

-- ============================================================================
-- 4. Cancelamento devolve o benefício do pacote
--    O site tentava apagar o uso, mas o cliente não tem permissão e a falha era silenciosa.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.return_package_usage_on_cancel()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.client_package_usage WHERE appointment_id = NEW.id;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_return_package_usage_on_cancel ON public.appointments;
CREATE TRIGGER trg_return_package_usage_on_cancel
  AFTER UPDATE ON public.appointments
  FOR EACH ROW
  WHEN (NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled')
  EXECUTE FUNCTION public.return_package_usage_on_cancel();

-- ============================================================================
-- 5. Agendamentos: o que o cliente pode gravar
-- ============================================================================
-- O prefixo "a_" faz este gatilho rodar antes das demais validações.
CREATE OR REPLACE FUNCTION public.guard_client_appointment_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  -- Dois clientes confirmando o mesmo horário ao mesmo tempo passavam pela checagem de conflito.
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(hashtext(
      'appointment:' || COALESCE(NEW.barber_id, public.get_default_barber_id())::text
      || ':' || NEW.appointment_date::text));
  END IF;

  -- Rotinas internas (sem usuário), admin e o próprio barbeiro não são limitados aqui.
  IF v_uid IS NULL
     OR public.has_role(v_uid, 'admin')
     OR NEW.barber_id = public.get_my_barber_id()
  THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Cliente só pode cancelar; qualquer outra coluna permanece como estava.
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
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS a_guard_client_appointment_write ON public.appointments;
CREATE TRIGGER a_guard_client_appointment_write
  BEFORE INSERT OR UPDATE ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.guard_client_appointment_write();

-- Qualquer pessoa sem login podia criar agendamentos e bloquear a agenda.
DROP POLICY IF EXISTS "Public guest appointments" ON public.appointments;
DROP POLICY IF EXISTS "Public insert appointment services" ON public.appointment_services;
DROP POLICY IF EXISTS "Public insert blocked slots for appointments" ON public.blocked_slots;

-- Faltava permissão de INSERT ao admin: agendar para cliente cadastrado falhava.
DROP POLICY IF EXISTS "Admins can insert appointments" ON public.appointments;
CREATE POLICY "Admins can insert appointments" ON public.appointments
  FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "Admins can insert appointment services" ON public.appointment_services;
CREATE POLICY "Admins can insert appointment services" ON public.appointment_services
  FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- ============================================================================
-- 6. Assinaturas: preço e validade vêm do pacote, não do navegador
-- ============================================================================
CREATE OR REPLACE FUNCTION public.guard_client_package_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS a_guard_client_package_insert ON public.client_packages;
CREATE TRIGGER a_guard_client_package_insert
  BEFORE INSERT ON public.client_packages
  FOR EACH ROW EXECUTE FUNCTION public.guard_client_package_insert();

-- ============================================================================
-- 7. Dados pessoais expostos
-- ============================================================================
-- Nome e telefone de clientes avulsos eram legíveis e editáveis por qualquer pessoa.
DROP POLICY IF EXISTS "Anyone can create guest clients" ON public.guest_clients;
DROP POLICY IF EXISTS "Anyone can view guest clients" ON public.guest_clients;
DROP POLICY IF EXISTS "Anyone can update guest clients" ON public.guest_clients;
DROP POLICY IF EXISTS "Staff can view guest clients" ON public.guest_clients;
DROP POLICY IF EXISTS "Staff can create guest clients" ON public.guest_clients;
DROP POLICY IF EXISTS "Staff can update guest clients" ON public.guest_clients;
CREATE POLICY "Staff can view guest clients" ON public.guest_clients
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin') OR public.is_barber());
CREATE POLICY "Staff can create guest clients" ON public.guest_clients
  FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin') OR public.is_barber());
CREATE POLICY "Staff can update guest clients" ON public.guest_clients
  FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin') OR public.is_barber());

-- A política pública entregava o perfil inteiro (com telefone) de quem avaliou.
DROP POLICY IF EXISTS "Anyone can view profile names for public features" ON public.profiles;
CREATE OR REPLACE FUNCTION public.get_public_rating_profiles(p_user_ids UUID[])
RETURNS TABLE (user_id UUID, name TEXT, avatar_url TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.user_id, p.name, p.avatar_url
  FROM public.profiles p
  WHERE p.user_id = ANY (p_user_ids)
    AND EXISTS (SELECT 1 FROM public.ratings r WHERE r.user_id = p.user_id AND r.is_public = true);
$$;
GRANT EXECUTE ON FUNCTION public.get_public_rating_profiles(UUID[]) TO anon, authenticated;

-- Só se avalia o próprio atendimento, e depois de concluído.
DROP POLICY IF EXISTS "Users can create own ratings" ON public.ratings;
CREATE POLICY "Users can create own ratings" ON public.ratings
  FOR INSERT TO authenticated WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (
      SELECT 1 FROM public.appointments a
      WHERE a.id = appointment_id AND a.user_id = auth.uid() AND a.status = 'completed'
    )
  );

-- Listava publicamente quem são os administradores ("Users can view own roles" atende o app).
DROP POLICY IF EXISTS "Anyone can view admin roles" ON public.user_roles;
-- Qualquer cliente podia criar notificações falsas para outro usuário (só gatilhos criam).
DROP POLICY IF EXISTS "Authenticated users can receive notifications" ON public.notifications;
-- Política duplicada.
DROP POLICY IF EXISTS "Users can insert own usage" ON public.client_package_usage;
-- Tabela antiga, sem uso no app, aberta para escrita anônima.
DROP POLICY IF EXISTS "Anyone can insert subscriptions" ON public.onesignal_subscriptions;
DROP POLICY IF EXISTS "Anyone can update subscriptions" ON public.onesignal_subscriptions;

-- ============================================================================
-- 8. Inscrições de push: antes, qualquer pessoa lia, alterava e apagava todas
-- ============================================================================
DROP POLICY IF EXISTS "Public delete push subs" ON public.push_subscriptions;
DROP POLICY IF EXISTS "Public insert push subs" ON public.push_subscriptions;
DROP POLICY IF EXISTS "Public read push subs" ON public.push_subscriptions;
DROP POLICY IF EXISTS "Public update push subs" ON public.push_subscriptions;
DROP POLICY IF EXISTS "Users can view own push subs" ON public.push_subscriptions;
DROP POLICY IF EXISTS "Admins can manage push subs" ON public.push_subscriptions;
CREATE POLICY "Users can view own push subs" ON public.push_subscriptions
  FOR SELECT TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "Admins can manage push subs" ON public.push_subscriptions
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- O player_id é conhecido apenas pelo próprio aparelho; o dono vem da sessão, nunca do navegador.
CREATE OR REPLACE FUNCTION public.register_push_subscription(
  p_player_id TEXT, p_role TEXT, p_device_info JSONB DEFAULT '{}'::jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_player_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'INVALID_PLAYER_ID';
  END IF;
  IF p_role = 'cliente'
     OR (p_role = 'admin' AND public.has_role(auth.uid(), 'admin'))
     OR (p_role = 'barber' AND public.is_barber())
  THEN
    INSERT INTO public.push_subscriptions (player_id, role, user_id, device_info, ativo)
    VALUES (p_player_id, p_role, auth.uid(), COALESCE(p_device_info, '{}'::jsonb), true)
    ON CONFLICT (player_id) DO UPDATE SET
      role = EXCLUDED.role, user_id = EXCLUDED.user_id,
      device_info = EXCLUDED.device_info, ativo = true, updated_at = now();
  ELSE
    RAISE EXCEPTION 'NOT_ALLOWED: perfil de notificação não permitido';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.disable_push_subscription(p_player_id TEXT)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.push_subscriptions SET ativo = false, updated_at = now()
  WHERE player_id = p_player_id;
$$;
GRANT EXECUTE ON FUNCTION public.register_push_subscription(TEXT, TEXT, JSONB) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.disable_push_subscription(TEXT) TO anon, authenticated;

-- ============================================================================
-- 9. Link do calendário com token aleatório por agenda
--    O token antigo era fixo e estava no código do site.
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.calendar_feed_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token TEXT NOT NULL UNIQUE,
  barber_id UUID REFERENCES public.barbers(id) ON DELETE CASCADE, -- NULL = todas as agendas
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_feed_tokens_scope
  ON public.calendar_feed_tokens (COALESCE(barber_id, '00000000-0000-0000-0000-000000000000'::uuid));
ALTER TABLE public.calendar_feed_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.calendar_feed_tokens FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_calendar_feed_token(p_barber_id UUID DEFAULT NULL)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_token TEXT;
BEGIN
  IF NOT (public.has_role(auth.uid(), 'admin')
          OR COALESCE(p_barber_id = public.get_my_barber_id(), false)) THEN
    RAISE EXCEPTION 'NOT_ALLOWED: Acesso negado';
  END IF;

  INSERT INTO public.calendar_feed_tokens (token, barber_id)
  VALUES (replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), p_barber_id)
  ON CONFLICT DO NOTHING;

  SELECT token INTO v_token FROM public.calendar_feed_tokens
  WHERE barber_id IS NOT DISTINCT FROM p_barber_id;
  RETURN v_token;
END;
$$;
REVOKE ALL ON FUNCTION public.get_calendar_feed_token(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_calendar_feed_token(UUID) TO authenticated;

-- ============================================================================
-- 10. Envio de push pelo banco
--     - segredo interno para a edge function reconhecer o banco
--     - a chave anon embutida estava corrompida (assinatura não conferia)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.internal_secrets (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
ALTER TABLE public.internal_secrets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.internal_secrets FROM anon, authenticated;
INSERT INTO public.internal_secrets (name, value)
VALUES ('send_push', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
ON CONFLICT (name) DO NOTHING;

CREATE OR REPLACE FUNCTION public.send_push_on_new_appointment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_admin_enabled   BOOLEAN := true;
  v_admin_new_apt   BOOLEAN := true;
  client_name       TEXT;
  barber_name       TEXT;
  barber_uid        UUID;
  barber_push       BOOLEAN;
  apt_time          TEXT;
  apt_date          TEXT;
  msg_text          TEXT;
  request_id        BIGINT;
  function_url      TEXT;
  anon_key          TEXT;
BEGIN
  SELECT
    COALESCE(s.admin_enabled, true),
    COALESCE(s.admin_new_appointment, true)
  INTO v_admin_enabled, v_admin_new_apt
  FROM public.push_notification_settings s
  WHERE s.singleton_key = 'default'
  LIMIT 1;

  IF COALESCE(v_admin_enabled, true) IS NOT TRUE
     OR COALESCE(v_admin_new_apt, true) IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  IF NEW.guest_name IS NOT NULL AND trim(NEW.guest_name) <> '' THEN
    client_name := NEW.guest_name;
  ELSE
    SELECT name INTO client_name FROM public.profiles WHERE user_id = NEW.user_id;
    IF client_name IS NULL OR trim(client_name) = '' THEN
      client_name := 'Novo cliente';
    END IF;
  END IF;

  SELECT b.name, b.user_id, COALESCE(b.notify_push, true)
  INTO barber_name, barber_uid, barber_push
  FROM public.barbers b
  WHERE b.id = NEW.barber_id;

  apt_time := to_char(NEW.appointment_time::time, 'HH24:MI');
  apt_date := to_char(NEW.appointment_date, 'DD/MM/YYYY');
  msg_text := client_name || ' agendou'
    || COALESCE(' com ' || barber_name, '')
    || ' para ' || apt_date || ' às ' || apt_time;

  function_url := current_setting('app.settings.supabase_url', true) || '/functions/v1/send-push';
  anon_key := current_setting('app.settings.anon_key', true);

  IF function_url IS NULL OR function_url = '/functions/v1/send-push' OR anon_key IS NULL OR anon_key = '' THEN
    function_url := 'https://etfujmuzwzzhztucqbek.supabase.co/functions/v1/send-push';
    anon_key := 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImV0ZnVqbXV6d3p6aHp0dWNxYmVrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njc4MjA3NTQsImV4cCI6MjA4MzM5Njc1NH0.J0EQtBMyiVchphMa3OijiPjr7j3l44oFlMPkfXAFYo0';
  END IF;

  -- Push para Admins
  SELECT net.http_post(
    url := function_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || anon_key,
      'apikey', anon_key,
      'x-internal-secret', (SELECT value FROM public.internal_secrets WHERE name = 'send_push')
    ),
    body := jsonb_build_object(
      'role', 'admin',
      'title', '📅 Novo Agendamento',
      'message', msg_text,
      'url', '/admin/agenda',
      'data', jsonb_build_object('appointment_id', NEW.id, 'barber_id', NEW.barber_id)
    ),
    timeout_milliseconds := 5000
  ) INTO request_id;

  -- Push exclusivo para o Barbeiro escolhido quando notify_push estiver ativo (e não for admin para evitar duplicata)
  IF barber_uid IS NOT NULL
     AND COALESCE(barber_push, true) IS TRUE
     AND NOT EXISTS (
       SELECT 1 FROM public.user_roles ur WHERE ur.user_id = barber_uid AND ur.role = 'admin'
     )
  THEN
    SELECT net.http_post(
      url := function_url,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || anon_key,
        'apikey', anon_key,
        'x-internal-secret', (SELECT value FROM public.internal_secrets WHERE name = 'send_push')
      ),
      body := jsonb_build_object(
        'role', 'barber',
        'user_id', barber_uid,
        'title', '📅 Novo Agendamento para Você',
        'message', msg_text,
        'url', '/barbeiro/agenda',
        'data', jsonb_build_object('appointment_id', NEW.id, 'barber_id', NEW.barber_id)
      ),
      timeout_milliseconds := 5000
    ) INTO request_id;
  END IF;

  RETURN NEW;
END;
$function$;


CREATE OR REPLACE FUNCTION public.send_upcoming_appointment_reminders()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_client_enabled   BOOLEAN := true;
  v_reminder_enabled BOOLEAN := true;
  v_minutes          INTEGER := 60;
  v_title            TEXT := '⏰ Lembrete de Agendamento';
  v_template         TEXT := 'Você tem um agendamento na barbearia hoje às {horario}{barbeiro_em}.';
  v_now_brt          TIMESTAMP := timezone('America/Sao_Paulo', now());
  function_url       TEXT;
  anon_key           TEXT;
  rec                RECORD;
  v_apt_time         TEXT;
  v_barber_em        TEXT;
  v_msg              TEXT;
  v_request_id       BIGINT;
  v_count            INTEGER := 0;
BEGIN
  SELECT
    COALESCE(s.client_enabled, true),
    COALESCE(s.client_reminder_1h, true),
    GREATEST(10, LEAST(180, COALESCE(s.reminder_minutes_before, 60))),
    COALESCE(NULLIF(trim(s.reminder_title), ''), '⏰ Lembrete de Agendamento'),
    COALESCE(NULLIF(trim(s.reminder_message_template), ''), 'Você tem um agendamento na barbearia hoje às {horario}{barbeiro_em}.')
  INTO v_client_enabled, v_reminder_enabled, v_minutes, v_title, v_template
  FROM public.push_notification_settings s
  WHERE s.singleton_key = 'default'
  LIMIT 1;

  IF COALESCE(v_client_enabled, true) IS NOT TRUE
     OR COALESCE(v_reminder_enabled, true) IS NOT TRUE THEN
    RETURN 0;
  END IF;

  function_url := current_setting('app.settings.supabase_url', true) || '/functions/v1/send-push';
  anon_key := current_setting('app.settings.anon_key', true);

  IF function_url IS NULL OR function_url = '/functions/v1/send-push' OR anon_key IS NULL OR anon_key = '' THEN
    function_url := 'https://etfujmuzwzzhztucqbek.supabase.co/functions/v1/send-push';
    anon_key := 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImV0ZnVqbXV6d3p6aHp0dWNxYmVrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njc4MjA3NTQsImV4cCI6MjA4MzM5Njc1NH0.J0EQtBMyiVchphMa3OijiPjr7j3l44oFlMPkfXAFYo0';
  END IF;

  FOR rec IN
    SELECT
      a.id,
      a.user_id,
      a.appointment_date,
      a.appointment_time,
      b.name AS barber_name,
      p.name AS client_name
    FROM public.appointments a
    LEFT JOIN public.barbers b ON b.id = a.barber_id
    LEFT JOIN public.profiles p ON p.user_id = a.user_id
    WHERE a.status IN ('pending', 'confirmed')
      AND a.reminder_1h_sent_at IS NULL
      AND a.user_id IS NOT NULL
      AND a.guest_client_id IS NULL
      AND (a.guest_name IS NULL OR trim(a.guest_name) = '')
      AND a.appointment_date BETWEEN (v_now_brt::date - 1) AND (v_now_brt::date + 1)
      AND ((a.appointment_date::timestamp + a.appointment_time::time) - make_interval(mins => v_minutes)) <= v_now_brt
      AND v_now_brt < ((a.appointment_date::timestamp + a.appointment_time::time) - INTERVAL '5 minutes')
      AND ((a.appointment_date::timestamp + a.appointment_time::time) - timezone('America/Sao_Paulo', COALESCE(a.created_at, now()))) > INTERVAL '5 minutes'
    ORDER BY a.appointment_date, a.appointment_time
    FOR UPDATE OF a SKIP LOCKED
  LOOP
    UPDATE public.appointments
    SET reminder_1h_sent_at = now()
    WHERE id = rec.id;

    v_apt_time := to_char(rec.appointment_time::time, 'HH24:MI');
    v_barber_em := CASE
      WHEN rec.barber_name IS NOT NULL AND trim(rec.barber_name) <> '' THEN ' com ' || rec.barber_name
      ELSE ''
    END;

    v_msg := v_template;
    v_msg := replace(v_msg, '{horario}', v_apt_time);
    v_msg := replace(v_msg, '{barbeiro_em}', v_barber_em);
    v_msg := replace(v_msg, '{barbeiro}', COALESCE(rec.barber_name, ''));
    v_msg := replace(v_msg, '{cliente}', COALESCE(NULLIF(trim(rec.client_name), ''), 'cliente'));

    SELECT net.http_post(
      url := function_url,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || anon_key,
        'apikey', anon_key,
        'x-internal-secret', (SELECT value FROM public.internal_secrets WHERE name = 'send_push')
      ),
      body := jsonb_build_object(
        'role', 'cliente',
        'user_id', rec.user_id,
        'title', v_title,
        'message', v_msg,
        'url', 'https://delonbarber.com/cliente',
        'data', jsonb_build_object('type', 'appointment_reminder_1h', 'appointment_id', rec.id)
      ),
      timeout_milliseconds := 5000
    ) INTO v_request_id;

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$function$;


-- ============================================================================
-- 11. Rotinas internas não devem ser chamadas pelo navegador (o cron continua podendo)
-- ============================================================================
REVOKE ALL ON FUNCTION public.auto_complete_appointments() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.advance_sequential_cycles() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.send_upcoming_appointment_reminders() FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 12. Cancelar ou reagendar não liberava o horário
--     "OLD IS NOT NULL" só é verdadeiro quando TODAS as colunas estão preenchidas,
--     então os ramos de liberação nunca executavam.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.sync_blocked_slots()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_barber_id  UUID := COALESCE(NEW.barber_id, public.get_default_barber_id());
  v_is_active  BOOLEAN := COALESCE(NEW.status IN ('pending', 'confirmed'), false);
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IS NOT DISTINCT FROM NEW.status
       AND OLD.appointment_date = NEW.appointment_date
       AND OLD.appointment_time = NEW.appointment_time
       AND OLD.total_duration IS NOT DISTINCT FROM NEW.total_duration
       AND OLD.barber_id IS NOT DISTINCT FROM NEW.barber_id
    THEN
      RETURN NEW;
    END IF;

    DELETE FROM public.blocked_slots
    WHERE appointment_id = NEW.id AND is_manual = false;
  END IF;

  IF v_is_active THEN
    INSERT INTO public.blocked_slots
      (blocked_date, blocked_time, reason, is_manual, appointment_id, barber_id)
    SELECT NEW.appointment_date,
           NEW.appointment_time + make_interval(mins => m),
           'Agendamento', false, NEW.id, v_barber_id
    FROM generate_series(0, GREATEST(COALESCE(NEW.total_duration, 30), 1) - 1, 30) AS m
    ON CONFLICT (blocked_date, blocked_time, barber_id)
      DO UPDATE SET appointment_id = NEW.id, reason = 'Agendamento', is_manual = false
      WHERE blocked_slots.appointment_id IS NULL
         OR blocked_slots.appointment_id = NEW.id;
  END IF;

  RETURN NEW;
END;
$$;

-- Libera os horários presos por agendamentos já encerrados (bloqueios manuais não são tocados).
DELETE FROM public.blocked_slots bs
USING public.appointments a
WHERE a.id = bs.appointment_id
  AND bs.is_manual = false
  AND a.status IN ('cancelled', 'completed', 'no_show');
