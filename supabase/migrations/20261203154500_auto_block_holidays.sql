-- ============================================================================
-- Bloqueio automático de feriados nacionais brasileiros + feriados personalizados
-- e exceções por barbeiro ou geral no painel.
-- Nota: 100% idempotente e seguro para executar em bloco único no SQL Editor.
-- ============================================================================

-- 1. Configuração por barbeiro para ativar/desativar bloqueio automático de feriados nacionais
ALTER TABLE public.barbers
  ADD COLUMN IF NOT EXISTS auto_block_holidays BOOLEAN NOT NULL DEFAULT true;

-- 2. Tabela de feriados personalizados e exceções (liberar feriado nacional ou adicionar municipal)
CREATE TABLE IF NOT EXISTS public.holidays (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  barber_id UUID REFERENCES public.barbers(id) ON DELETE CASCADE,
  holiday_date DATE NOT NULL,
  name TEXT NOT NULL,
  is_recurring BOOLEAN NOT NULL DEFAULT false,
  is_blocked BOOLEAN NOT NULL DEFAULT true,
  source TEXT NOT NULL DEFAULT 'custom' CHECK (source IN ('national', 'custom')),
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_holidays_global_date
  ON public.holidays(holiday_date)
  WHERE barber_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_holidays_barber_date
  ON public.holidays(holiday_date, barber_id)
  WHERE barber_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_holidays_recurring_mmdd
  ON public.holidays(EXTRACT(MONTH FROM holiday_date), EXTRACT(DAY FROM holiday_date))
  WHERE is_recurring = true;

DROP TRIGGER IF EXISTS update_holidays_updated_at ON public.holidays;
CREATE TRIGGER update_holidays_updated_at
  BEFORE UPDATE ON public.holidays
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- 3. RLS policies para holidays
ALTER TABLE public.holidays ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Anyone can view holidays" ON public.holidays;
CREATE POLICY "Anyone can view holidays" ON public.holidays
  FOR SELECT USING (true);

DROP POLICY IF EXISTS "Admins can manage all holidays" ON public.holidays;
CREATE POLICY "Admins can manage all holidays" ON public.holidays
  FOR ALL USING (public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "Barbers can manage own holidays" ON public.holidays;
CREATE POLICY "Barbers can manage own holidays" ON public.holidays
  FOR ALL
  USING (barber_id IS NOT NULL AND barber_id = public.get_my_barber_id())
  WITH CHECK (barber_id IS NOT NULL AND barber_id = public.get_my_barber_id());

-- 4. Cálculo determinístico do Domingo de Páscoa gregoriano (Meeus/Jones/Butcher)
CREATE OR REPLACE FUNCTION public.get_brazilian_easter(p_year INT)
RETURNS DATE
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  a INT := p_year % 19;
  b INT := p_year / 100;
  c INT := p_year % 100;
  d INT := b / 4;
  e INT := b % 4;
  f INT := (b + 8) / 25;
  g INT := (b - f + 1) / 3;
  h INT := (19 * a + b - d - g + 15) % 30;
  i INT := c / 4;
  k INT := c % 4;
  l INT := (32 + 2 * e + 2 * i - h - k) % 7;
  m INT := (a + 11 * h + 22 * l) / 451;
  v_month INT := (h + l - 7 * m + 114) / 31;
  v_day INT := ((h + l - 7 * m + 114) % 31) + 1;
BEGIN
  RETURN make_date(p_year, v_month, v_day);
END;
$$;

-- 5. Feriados nacionais brasileiros (fixos e móveis)
CREATE OR REPLACE FUNCTION public.get_brazilian_national_holiday_name(p_date DATE)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_year INT := EXTRACT(YEAR FROM p_date)::INT;
  v_mmdd TEXT := to_char(p_date, 'MM-DD');
  v_easter DATE := public.get_brazilian_easter(v_year);
BEGIN
  CASE v_mmdd
    WHEN '01-01' THEN RETURN 'Confraternização Universal';
    WHEN '04-21' THEN RETURN 'Tiradentes';
    WHEN '05-01' THEN RETURN 'Dia do Trabalho';
    WHEN '09-07' THEN RETURN 'Independência do Brasil';
    WHEN '10-12' THEN RETURN 'Nossa Senhora Aparecida';
    WHEN '11-02' THEN RETURN 'Finados';
    WHEN '11-15' THEN RETURN 'Proclamação da República';
    WHEN '11-20' THEN RETURN 'Dia da Consciência Negra';
    WHEN '12-25' THEN RETURN 'Natal';
    ELSE NULL;
  END CASE;

  IF p_date = (v_easter - 47) THEN
    RETURN 'Carnaval';
  ELSIF p_date = (v_easter - 2) THEN
    RETURN 'Sexta-feira Santa';
  ELSIF p_date = v_easter THEN
    RETURN 'Páscoa';
  ELSIF p_date = (v_easter + 60) THEN
    RETURN 'Corpus Christi';
  END IF;

  RETURN NULL;
END;
$$;

-- 6. Resolve se uma data está bloqueada por feriado para determinado barbeiro (ou global)
CREATE OR REPLACE FUNCTION public.get_blocked_holiday_name(p_date DATE, p_barber_id UUID DEFAULT NULL)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rec RECORD;
  v_mm INT := EXTRACT(MONTH FROM p_date)::INT;
  v_dd INT := EXTRACT(DAY FROM p_date)::INT;
  v_auto_national BOOLEAN := true;
BEGIN
  -- 1) Override/feriado específico do barbeiro (data exata primeiro, depois recorrente)
  IF p_barber_id IS NOT NULL THEN
    SELECT name, is_blocked
    INTO v_rec
    FROM public.holidays
    WHERE barber_id = p_barber_id
      AND (
        holiday_date = p_date
        OR (
          is_recurring = true
          AND EXTRACT(MONTH FROM holiday_date)::INT = v_mm
          AND EXTRACT(DAY FROM holiday_date)::INT = v_dd
        )
      )
    ORDER BY (holiday_date = p_date) DESC, created_at DESC
    LIMIT 1;

    IF FOUND THEN
      IF v_rec.is_blocked THEN
        RETURN v_rec.name;
      ELSE
        RETURN NULL;
      END IF;
    END IF;
  END IF;

  -- 2) Override/feriado global (barber_id IS NULL)
  SELECT name, is_blocked
  INTO v_rec
  FROM public.holidays
  WHERE barber_id IS NULL
    AND (
      holiday_date = p_date
      OR (
        is_recurring = true
        AND EXTRACT(MONTH FROM holiday_date)::INT = v_mm
        AND EXTRACT(DAY FROM holiday_date)::INT = v_dd
      )
    )
  ORDER BY (holiday_date = p_date) DESC, created_at DESC
  LIMIT 1;

  IF FOUND THEN
    IF v_rec.is_blocked THEN
      RETURN v_rec.name;
    ELSE
      RETURN NULL;
    END IF;
  END IF;

  -- 3) Feriado nacional automático (se ativo para o barbeiro)
  IF p_barber_id IS NOT NULL THEN
    SELECT COALESCE(auto_block_holidays, true)
    INTO v_auto_national
    FROM public.barbers
    WHERE id = p_barber_id;
  END IF;

  IF COALESCE(v_auto_national, true) THEN
    RETURN public.get_brazilian_national_holiday_name(p_date);
  END IF;

  RETURN NULL;
END;
$$;

-- 7. Atualiza trigger validate_appointment_no_conflict preservando todas as regras anteriores
-- (multi-barbeiros, is_force_booking, business_hours, VIP sábado/fim de semana) + feriados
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
  bh RECORD;
  dow_int INT;
  today_brt DATE;
  v_holiday_name TEXT;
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

  -- ===== Validação de horário de funcionamento e almoço (por barbeiro, fallback geral) =====
  SELECT * INTO bh
  FROM public.business_hours
  WHERE day_of_week = dow_int
    AND barber_id = NEW.barber_id
  LIMIT 1;

  IF NOT FOUND THEN
    SELECT * INTO bh
    FROM public.business_hours
    WHERE day_of_week = dow_int
      AND barber_id IS NULL
    LIMIT 1;
  END IF;

  IF NOT FOUND OR bh.is_open IS NOT TRUE THEN
    RAISE EXCEPTION 'CLOSED_DAY: O estabelecimento não atende neste dia da semana (dia %, data %)',
      dow_int, NEW.appointment_date;
  END IF;

  -- ===== Bloqueio de Sábado (e Domingo) para clientes de assinatura VIP / exclusivos =====
  IF NEW.guest_client_id IS NULL
     AND (NEW.guest_name IS NULL OR trim(NEW.guest_name) = '')
  THEN
    IF dow_int IN (0, 6) AND EXISTS (
      SELECT 1
      FROM public.client_packages cp
      WHERE cp.user_id = NEW.user_id
        AND cp.status = 'active'
        AND cp.end_date >= today_brt
    ) THEN
      RAISE EXCEPTION 'VIP_SATURDAY_BLOCKED: Clientes com assinatura VIP não podem agendar aos sábados ou domingos. Escolha entre segunda e sexta conforme configurado no painel.';
    END IF;

    IF dow_int = 6 AND EXISTS (
      SELECT 1
      FROM public.exclusive_clients ec
      WHERE ec.user_id = NEW.user_id
    ) THEN
      RAISE EXCEPTION 'VIP_SATURDAY_BLOCKED: Clientes exclusivos não podem agendar aos sábados.';
    END IF;
  END IF;

  IF new_start < bh.open_time::TIME OR new_end > bh.close_time::TIME THEN
    RAISE EXCEPTION 'OUTSIDE_HOURS: Horário fora do expediente. Expediente: % às %. Solicitado: % até %',
      to_char(bh.open_time::TIME, 'HH24:MI'), to_char(bh.close_time::TIME, 'HH24:MI'),
      to_char(new_start, 'HH24:MI'), to_char(new_end, 'HH24:MI');
  END IF;

  IF bh.lunch_start IS NOT NULL AND bh.lunch_end IS NOT NULL
     AND bh.lunch_start::TIME < bh.lunch_end::TIME
     AND new_start < bh.lunch_end::TIME AND new_end > bh.lunch_start::TIME THEN
    RAISE EXCEPTION 'LUNCH_BREAK: Horário indisponível - intervalo das % às %',
      to_char(bh.lunch_start::TIME, 'HH24:MI'), to_char(bh.lunch_end::TIME, 'HH24:MI');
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

GRANT EXECUTE ON FUNCTION public.get_brazilian_easter(INT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_brazilian_national_holiday_name(DATE) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_blocked_holiday_name(DATE, UUID) TO anon, authenticated;
