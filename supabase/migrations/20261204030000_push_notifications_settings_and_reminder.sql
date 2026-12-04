-- ============================================================================
-- Controle de Notificações Push (Admin + Cliente), Lembrete 1h antes e Log de Envios
-- Nota: 100% idempotente e seguro para executar em bloco único no SQL Editor.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_net;

-- 1. Configurações centralizadas de notificações push
CREATE TABLE IF NOT EXISTS public.push_notification_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  singleton_key TEXT NOT NULL UNIQUE DEFAULT 'default',
  admin_enabled BOOLEAN NOT NULL DEFAULT true,
  admin_new_appointment BOOLEAN NOT NULL DEFAULT true,
  admin_cancelled_appointment BOOLEAN NOT NULL DEFAULT true,
  admin_payment_confirmed BOOLEAN NOT NULL DEFAULT true,
  client_enabled BOOLEAN NOT NULL DEFAULT true,
  client_reminder_1h BOOLEAN NOT NULL DEFAULT true,
  reminder_minutes_before INTEGER NOT NULL DEFAULT 60
    CHECK (reminder_minutes_before BETWEEN 10 AND 180),
  reminder_title TEXT NOT NULL DEFAULT '⏰ Lembrete de Agendamento',
  reminder_message_template TEXT NOT NULL DEFAULT 'Você tem um agendamento na barbearia hoje às {horario}{barbeiro_em}.',
  client_appointment_confirmed BOOLEAN NOT NULL DEFAULT true,
  client_appointment_cancelled BOOLEAN NOT NULL DEFAULT true,
  client_payment_confirmed BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.push_notification_settings
  ADD COLUMN IF NOT EXISTS client_appointment_confirmed BOOLEAN NOT NULL DEFAULT true;

INSERT INTO public.push_notification_settings (singleton_key)
VALUES ('default')
ON CONFLICT (singleton_key) DO NOTHING;

DROP TRIGGER IF EXISTS update_push_notification_settings_updated_at ON public.push_notification_settings;
CREATE TRIGGER update_push_notification_settings_updated_at
  BEFORE UPDATE ON public.push_notification_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.push_notification_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Anyone can read push notification settings" ON public.push_notification_settings;
CREATE POLICY "Anyone can read push notification settings" ON public.push_notification_settings
  FOR SELECT USING (true);

DROP POLICY IF EXISTS "Admins can manage push notification settings" ON public.push_notification_settings;
CREATE POLICY "Admins can manage push notification settings" ON public.push_notification_settings
  FOR ALL USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- 2. Histórico de notificações personalizadas enviadas para clientes
CREATE TABLE IF NOT EXISTS public.push_broadcast_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  target_url TEXT NOT NULL DEFAULT '/agendar',
  sent_count INTEGER NOT NULL DEFAULT 0,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.push_broadcast_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can manage push broadcast logs" ON public.push_broadcast_logs;
CREATE POLICY "Admins can manage push broadcast logs" ON public.push_broadcast_logs
  FOR ALL USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- 3. Rastreamento do lembrete automático na tabela appointments
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS reminder_1h_sent_at TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS idx_appointments_reminder_pending
  ON public.appointments (appointment_date, appointment_time)
  WHERE status IN ('pending', 'confirmed') AND reminder_1h_sent_at IS NULL;

-- Se data ou horário forem remarcados, libera novo envio do lembrete para o novo horário
CREATE OR REPLACE FUNCTION public.reset_appointment_reminder_on_reschedule()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.appointment_date IS DISTINCT FROM OLD.appointment_date
     OR NEW.appointment_time IS DISTINCT FROM OLD.appointment_time THEN
    NEW.reminder_1h_sent_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_reset_appointment_reminder_on_reschedule ON public.appointments;
CREATE TRIGGER trg_reset_appointment_reminder_on_reschedule
  BEFORE UPDATE ON public.appointments
  FOR EACH ROW
  EXECUTE FUNCTION public.reset_appointment_reminder_on_reschedule();

-- Desativa eventuais player_ids sintéticos inválidos (ex: 'local-...') que bloqueiam lotes do OneSignal
UPDATE public.push_subscriptions
SET ativo = false, updated_at = now()
WHERE ativo = true
  AND player_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

-- 4. RPC segura para contar dispositivos ativos inscritos por papel (Admin, Barbeiro, Cliente)
CREATE OR REPLACE FUNCTION public.get_push_subscription_counts()
RETURNS TABLE (
  admin_count INTEGER,
  barber_count INTEGER,
  client_count INTEGER
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Acesso negado';
  END IF;

  RETURN QUERY
  SELECT
    COUNT(DISTINCT CASE WHEN ps.role = 'admin' THEN ps.player_id END)::INT AS admin_count,
    COUNT(DISTINCT CASE WHEN ps.role = 'barber' THEN ps.player_id END)::INT AS barber_count,
    COUNT(DISTINCT CASE WHEN ps.role = 'cliente' THEN ps.player_id END)::INT AS client_count
  FROM public.push_subscriptions ps
  WHERE ps.ativo = true
    AND ps.player_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_push_subscription_counts() TO authenticated;

-- 5. Atualiza trigger de novo agendamento para respeitar push_notification_settings
CREATE OR REPLACE FUNCTION public.send_push_on_new_appointment()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
    anon_key := 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJldGZ1am11end6emh6dHVjcWJlayIsInJvbGUiOiJhbm9uIiwiaWF0IjoxNzY3ODIwNzU0LCJleHAiOjIwODMzOTY3NTR9.J0EQtBMyiVchphMa3OijiPjr7j3l44oFlMPkfXAFYo0';
  END IF;

  -- Push para Admins
  SELECT net.http_post(
    url := function_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || anon_key,
      'apikey', anon_key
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
        'apikey', anon_key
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
$$;

-- 6. Função de lembrete automático 1 hora antes para clientes
CREATE OR REPLACE FUNCTION public.send_upcoming_appointment_reminders()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
    anon_key := 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJldGZ1am11end6emh6dHVjcWJlayIsInJvbGUiOiJhbm9uIiwiaWF0IjoxNzY3ODIwNzU0LCJleHAiOjIwODMzOTY3NTR9.J0EQtBMyiVchphMa3OijiPjr7j3l44oFlMPkfXAFYo0';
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
        'apikey', anon_key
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
$$;

-- 7. Agenda o job minuto a minuto no pg_cron (caso pg_cron esteja disponível)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'send_appointment_reminders_1h_job') THEN
      PERFORM cron.unschedule('send_appointment_reminders_1h_job');
    END IF;
    PERFORM cron.schedule(
      'send_appointment_reminders_1h_job',
      '* * * * *',
      'SELECT public.send_upcoming_appointment_reminders();'
    );
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_cron não pôde ser agendado automaticamente: %', SQLERRM;
END;
$$;
