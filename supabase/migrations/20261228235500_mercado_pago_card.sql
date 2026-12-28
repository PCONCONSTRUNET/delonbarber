-- Cartão de crédito dentro do app (campos seguros do Mercado Pago)
-- Chave pública: feita para aparecer no navegador; só serve para tokenizar cartões
ALTER TABLE public.mercadopago_settings ADD COLUMN IF NOT EXISTS public_key TEXT;
ALTER TABLE public.online_payments ADD COLUMN IF NOT EXISTS charging_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.guard_mercadopago_settings()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    NEW.connected := OLD.connected;
    NEW.connected_at := OLD.connected_at;
    NEW.live_mode := OLD.live_mode;
    NEW.public_key := OLD.public_key;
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

-- Garante uma tentativa de cobrança por vez (evita cobrar duas vezes em toque duplo)
CREATE OR REPLACE FUNCTION public.mercadopago_claim_card(p_payment_id UUID, p_user_id UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.online_payments SET charging_at = now(), updated_at = now()
  WHERE id = p_payment_id AND user_id = p_user_id AND method = 'card' AND status = 'pending'
    AND expires_at > now()
    AND (charging_at IS NULL OR charging_at < now() - INTERVAL '90 seconds');
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.mercadopago_claim_card(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mercadopago_claim_card(UUID, UUID) TO service_role;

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
    AND (method = 'card' OR qr_code IS NOT NULL)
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
