-- ============================================================================
-- Atendimento personalizado em dias específicos + Bloqueio de assinantes em dias específicos
-- Nota: 100% idempotente e seguro para executar em bloco único no SQL Editor.
-- ============================================================================

-- 1. Tabela de atendimento personalizado em datas específicas
CREATE TABLE IF NOT EXISTS public.custom_day_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  barber_id UUID REFERENCES public.barbers(id) ON DELETE CASCADE,
  schedule_date DATE NOT NULL,
  is_open BOOLEAN NOT NULL DEFAULT true,
  open_time TIME NOT NULL DEFAULT '09:00:00',
  close_time TIME NOT NULL DEFAULT '19:00:00',
  lunch_start TIME NULL,
  lunch_end TIME NULL,
  reason TEXT NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (open_time < close_time OR is_open = false),
  CHECK (
    lunch_start IS NULL
    OR lunch_end IS NULL
    OR (lunch_start < lunch_end AND lunch_start >= open_time AND lunch_end <= close_time)
    OR is_open = false
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS custom_day_schedules_global_unique
  ON public.custom_day_schedules (schedule_date)
  WHERE barber_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS custom_day_schedules_barber_unique
  ON public.custom_day_schedules (schedule_date, barber_id)
  WHERE barber_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_custom_day_schedules_date
  ON public.custom_day_schedules (schedule_date);

DROP TRIGGER IF EXISTS update_custom_day_schedules_updated_at ON public.custom_day_schedules;
CREATE TRIGGER update_custom_day_schedules_updated_at
  BEFORE UPDATE ON public.custom_day_schedules
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.custom_day_schedules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Anyone can view custom day schedules" ON public.custom_day_schedules;
CREATE POLICY "Anyone can view custom day schedules" ON public.custom_day_schedules
  FOR SELECT USING (true);

DROP POLICY IF EXISTS "Admins can manage all custom day schedules" ON public.custom_day_schedules;
CREATE POLICY "Admins can manage all custom day schedules" ON public.custom_day_schedules
  FOR ALL USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "Barbers can manage own custom day schedules" ON public.custom_day_schedules;
CREATE POLICY "Barbers can manage own custom day schedules" ON public.custom_day_schedules
  FOR ALL USING (barber_id = public.get_my_barber_id())
  WITH CHECK (barber_id = public.get_my_barber_id());

-- 2. Tabela de bloqueio (ou exceção) de assinantes VIP em datas específicas
CREATE TABLE IF NOT EXISTS public.subscriber_blocked_dates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  barber_id UUID REFERENCES public.barbers(id) ON DELETE CASCADE,
  blocked_date DATE NOT NULL,
  is_blocked BOOLEAN NOT NULL DEFAULT true,
  reason TEXT NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS subscriber_blocked_dates_global_unique
  ON public.subscriber_blocked_dates (blocked_date)
  WHERE barber_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS subscriber_blocked_dates_barber_unique
  ON public.subscriber_blocked_dates (blocked_date, barber_id)
  WHERE barber_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_subscriber_blocked_dates_date
  ON public.subscriber_blocked_dates (blocked_date);

DROP TRIGGER IF EXISTS update_subscriber_blocked_dates_updated_at ON public.subscriber_blocked_dates;
CREATE TRIGGER update_subscriber_blocked_dates_updated_at
  BEFORE UPDATE ON public.subscriber_blocked_dates
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.subscriber_blocked_dates ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Anyone can view subscriber blocked dates" ON public.subscriber_blocked_dates;
CREATE POLICY "Anyone can view subscriber blocked dates" ON public.subscriber_blocked_dates
  FOR SELECT USING (true);

DROP POLICY IF EXISTS "Admins can manage all subscriber blocked dates" ON public.subscriber_blocked_dates;
CREATE POLICY "Admins can manage all subscriber blocked dates" ON public.subscriber_blocked_dates
  FOR ALL USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "Barbers can manage own subscriber blocked dates" ON public.subscriber_blocked_dates;
CREATE POLICY "Barbers can manage own subscriber blocked dates" ON public.subscriber_blocked_dates
  FOR ALL USING (barber_id = public.get_my_barber_id())
  WITH CHECK (barber_id = public.get_my_barber_id());

-- 3. Atualiza validate_appointment_no_conflict preservando todas as regras anteriores +
-- atendimento personalizado por data + bloqueio manual de assinantes por data
CREATE OR REPLACE FUNCTION public.validate_appointment_no_conflict()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  new_start TIME;
  new_end   TIME;
  conflicting RECORD;
  bh_is_open BOOLEAN := false;
  bh_open_time TIME;
  bh_close_time TIME;
  bh_lunch_start TIME;
  bh_lunch_end TIME;
  custom_rec RECORD;
  weekly_rec RECORD;
  sub_block_rec RECORD;
  dow_int INT;
  today_brt DATE;
  v_holiday_name TEXT;
  v_subscriber_explicitly_blocked BOOLEAN := NULL;
  v_subscriber_block_reason TEXT := NULL;
BEGIN
  -- Garante barber_id padrão (barbeiro dono) se não especificado
  IF NEW.barber_id IS NULL THEN
    NEW.barber_id := public.get_default_barber_id();
  ELSIF TG_OP = 'INSERT' AND NEW.status IN ('pending', 'confirmed') AND NOT EXISTS (
    SELECT 1 FROM public.barbers WHERE id = NEW.barber_id AND is_active = true
  ) THEN
    RAISE EXCEPTION 'BARBER_UNAVAILABLE: O profissional selecionado não está disponível no momento';
  END IF;

  IF NEW.status NOT IN ('pending', 'confirmed') THEN
    RETURN NEW;
  END IF;

  -- Encaixe / Corte Externo / Agendamento Manual: bypass intencional de todas as regras
  IF NEW.is_force_booking IS TRUE THEN
    RETURN NEW;
  END IF;

  -- Em UPDATE: só revalida se data/hora/duração/barbeiro mudou ou se o agendamento foi reativado.
  IF TG_OP = 'UPDATE'
     AND OLD.status IN ('pending','confirmed')
     AND OLD.appointment_date = NEW.appointment_date
     AND OLD.appointment_time = NEW.appointment_time
     AND OLD.total_duration IS NOT DISTINCT FROM NEW.total_duration
     AND OLD.barber_id IS NOT DISTINCT FROM NEW.barber_id
  THEN
    RETURN NEW;
  END IF;

  new_start := NEW.appointment_time::TIME;
  new_end   := new_start + (COALESCE(NEW.total_duration, 30) * INTERVAL '1 minute');
  dow_int   := EXTRACT(DOW FROM NEW.appointment_date::DATE)::int;
  today_brt := (timezone('America/Sao_Paulo', now()))::date;

  -- ===== Validação de Feriado (nacionais automáticos + personalizados/exceções) =====
  v_holiday_name := public.get_blocked_holiday_name(NEW.appointment_date::DATE, NEW.barber_id);
  IF v_holiday_name IS NOT NULL THEN
    RAISE EXCEPTION 'HOLIDAY_BLOCKED: Não há atendimento no feriado (% - %)',
      v_holiday_name, to_char(NEW.appointment_date::DATE, 'DD/MM/YYYY');
  END IF;

  -- ===== Validação de horário efetivo: primeiro atendimento personalizado da data, depois grade semanal =====
  SELECT * INTO custom_rec
  FROM public.custom_day_schedules
  WHERE schedule_date = NEW.appointment_date::DATE
    AND barber_id = NEW.barber_id
  LIMIT 1;

  IF NOT FOUND THEN
    SELECT * INTO custom_rec
    FROM public.custom_day_schedules
    WHERE schedule_date = NEW.appointment_date::DATE
      AND barber_id IS NULL
    LIMIT 1;
  END IF;

  IF FOUND THEN
    bh_is_open := custom_rec.is_open;
    bh_open_time := custom_rec.open_time;
    bh_close_time := custom_rec.close_time;
    bh_lunch_start := custom_rec.lunch_start;
    bh_lunch_end := custom_rec.lunch_end;
  ELSE
    SELECT * INTO weekly_rec
    FROM public.business_hours
    WHERE day_of_week = dow_int
      AND barber_id = NEW.barber_id
    LIMIT 1;

    IF NOT FOUND THEN
      SELECT * INTO weekly_rec
      FROM public.business_hours
      WHERE day_of_week = dow_int
        AND barber_id IS NULL
      LIMIT 1;
    END IF;

    IF FOUND THEN
      bh_is_open := weekly_rec.is_open;
      bh_open_time := weekly_rec.open_time;
      bh_close_time := weekly_rec.close_time;
      bh_lunch_start := weekly_rec.lunch_start;
      bh_lunch_end := weekly_rec.lunch_end;
    END IF;
  END IF;

  IF bh_is_open IS NOT TRUE THEN
    RAISE EXCEPTION 'CLOSED_DAY: O estabelecimento não atende neste dia (dia %, data %)',
      dow_int, NEW.appointment_date;
  END IF;

  -- ===== Bloqueio de dias específicos / Sábado (e Domingo) para assinantes VIP / exclusivos =====
  IF NEW.guest_client_id IS NULL
     AND (NEW.guest_name IS NULL OR trim(NEW.guest_name) = '')
  THEN
    -- Verifica regra explícita da data (barbeiro primeiro, fallback geral)
    SELECT is_blocked, reason INTO sub_block_rec
    FROM public.subscriber_blocked_dates
    WHERE blocked_date = NEW.appointment_date::DATE
      AND barber_id = NEW.barber_id
    LIMIT 1;

    IF NOT FOUND THEN
      SELECT is_blocked, reason INTO sub_block_rec
      FROM public.subscriber_blocked_dates
      WHERE blocked_date = NEW.appointment_date::DATE
        AND barber_id IS NULL
      LIMIT 1;
    END IF;

    IF FOUND THEN
      v_subscriber_explicitly_blocked := sub_block_rec.is_blocked;
      v_subscriber_block_reason := NULLIF(trim(COALESCE(sub_block_rec.reason, '')), '');
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.client_packages cp
      WHERE cp.user_id = NEW.user_id
        AND cp.status = 'active'
        AND cp.end_date >= today_brt
    ) THEN
      IF v_subscriber_explicitly_blocked IS TRUE THEN
        RAISE EXCEPTION 'VIP_DATE_BLOCKED: O atendimento para assinantes está bloqueado em % (%)',
          to_char(NEW.appointment_date::DATE, 'DD/MM/YYYY'),
          COALESCE(v_subscriber_block_reason, 'dia bloqueado para assinantes');
      ELSIF v_subscriber_explicitly_blocked IS NULL AND dow_int IN (0, 6) THEN
        RAISE EXCEPTION 'VIP_SATURDAY_BLOCKED: Clientes com assinatura VIP não podem agendar aos sábados ou domingos. Escolha entre segunda e sexta conforme configurado no painel.';
      END IF;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.exclusive_clients ec
      WHERE ec.user_id = NEW.user_id
    ) THEN
      IF v_subscriber_explicitly_blocked IS TRUE THEN
        RAISE EXCEPTION 'VIP_DATE_BLOCKED: O atendimento para clientes exclusivos/assinantes está bloqueado em % (%)',
          to_char(NEW.appointment_date::DATE, 'DD/MM/YYYY'),
          COALESCE(v_subscriber_block_reason, 'dia bloqueado');
      ELSIF v_subscriber_explicitly_blocked IS NULL AND dow_int = 6 THEN
        RAISE EXCEPTION 'VIP_SATURDAY_BLOCKED: Clientes exclusivos não podem agendar aos sábados.';
      END IF;
    END IF;
  END IF;

  IF new_start < bh_open_time::TIME OR new_end > bh_close_time::TIME THEN
    RAISE EXCEPTION 'OUTSIDE_HOURS: Horário fora do expediente. Expediente: % às %. Solicitado: % até %',
      to_char(bh_open_time::TIME, 'HH24:MI'), to_char(bh_close_time::TIME, 'HH24:MI'),
      to_char(new_start, 'HH24:MI'), to_char(new_end, 'HH24:MI');
  END IF;

  IF bh_lunch_start IS NOT NULL AND bh_lunch_end IS NOT NULL
     AND bh_lunch_start::TIME < bh_lunch_end::TIME
     AND new_start < bh_lunch_end::TIME AND new_end > bh_lunch_start::TIME THEN
    RAISE EXCEPTION 'LUNCH_BREAK: Horário indisponível - intervalo das % às %',
      to_char(bh_lunch_start::TIME, 'HH24:MI'), to_char(bh_lunch_end::TIME, 'HH24:MI');
  END IF;

  -- ===== Conflito com outros agendamentos DO MESMO BARBEIRO (cadeira independente!) =====
  SELECT a.id, a.appointment_time, a.total_duration
  INTO conflicting
  FROM public.appointments a
  WHERE a.appointment_date = NEW.appointment_date
    AND a.barber_id IS NOT DISTINCT FROM NEW.barber_id
    AND a.status IN ('pending', 'confirmed')
    AND a.id != NEW.id
    AND new_start < (a.appointment_time::TIME + (COALESCE(a.total_duration, 30) * INTERVAL '1 minute'))
    AND a.appointment_time::TIME < new_end
  LIMIT 1;

  IF conflicting.id IS NOT NULL THEN
    RAISE EXCEPTION 'SLOT_CONFLICT: Horário % já está ocupado para este profissional', NEW.appointment_time;
  END IF;

  -- ===== Bloqueios manuais DO MESMO BARBEIRO =====
  IF EXISTS (
    SELECT 1 FROM public.blocked_slots bs
    WHERE bs.blocked_date = NEW.appointment_date
      AND bs.barber_id IS NOT DISTINCT FROM NEW.barber_id
      AND bs.is_manual = true
      AND bs.blocked_time >= new_start
      AND bs.blocked_time < new_end
  ) THEN
    RAISE EXCEPTION 'SLOT_BLOCKED: O horário % está bloqueado manualmente', NEW.appointment_time;
  END IF;

  RETURN NEW;
END;
$$;
