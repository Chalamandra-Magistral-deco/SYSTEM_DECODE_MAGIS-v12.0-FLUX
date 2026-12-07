CREATE OR REPLACE FUNCTION public.refund_execution_credits(
  p_user_id uuid,
  p_operation_id text,
  p_reason text DEFAULT 'execution_failed'
)
RETURNS TABLE(
  allowed boolean,
  status text,
  balance integer,
  credits_refunded integer,
  replayed boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_balance integer;
  v_debit integer;
  v_refund_reference text;
  v_magis_status text;
  v_video_status text;
  v_magis_found boolean := false;
  v_video_found boolean := false;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN QUERY SELECT false, 'invalid_user_id', 0, 0, false;
    RETURN;
  END IF;

  IF p_operation_id IS NULL OR btrim(p_operation_id) = '' THEN
    RETURN QUERY SELECT false, 'invalid_operation_id', 0, 0, false;
    RETURN;
  END IF;

  v_refund_reference := p_operation_id || ':refund';

  -- Lock MAGIS operation when it exists.
  SELECT mo.status
  INTO v_magis_status
  FROM public.magis_operations AS mo
  WHERE mo.user_id = p_user_id
    AND mo.operation_id::text = p_operation_id
  FOR UPDATE;

  v_magis_found := FOUND;

  IF v_magis_found
     AND v_magis_status NOT IN ('pending', 'uncertain', 'failed') THEN
    RETURN QUERY SELECT false, 'operation_not_refundable', 0, 0, false;
    RETURN;
  END IF;

  -- Lock video operation when it exists.
  SELECT vo.status
  INTO v_video_status
  FROM public.video_operations AS vo
  WHERE vo.user_id = p_user_id
    AND vo.operation_id::text = p_operation_id
  FOR UPDATE;

  v_video_found := FOUND;

  IF v_video_found
     AND v_video_status NOT IN ('pending', 'failed') THEN
    RETURN QUERY SELECT false, 'operation_not_refundable', 0, 0, false;
    RETURN;
  END IF;

  -- Require a real, negative execution debit.
  SELECT -cl.delta
  INTO v_debit
  FROM public.credit_ledger AS cl
  WHERE cl.user_id = p_user_id
    AND cl.reason = 'execution_debit'
    AND cl.reference_id = p_operation_id
    AND cl.delta < 0
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'execution_debit_not_found', 0, 0, false;
    RETURN;
  END IF;

  -- Serialize financial changes for this account.
  SELECT ca.balance
  INTO v_balance
  FROM public.credit_accounts AS ca
  WHERE ca.user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'credit_account_not_found', 0, 0, false;
    RETURN;
  END IF;

  -- Idempotent replay: never issue a second credit.
  IF EXISTS (
    SELECT 1
    FROM public.credit_ledger AS cl
    WHERE cl.user_id = p_user_id
      AND cl.reason = 'execution_refund'
      AND cl.reference_id = v_refund_reference
  ) THEN
    UPDATE public.magis_operations AS mo
    SET status = 'failed',
        completed_at = COALESCE(mo.completed_at, now()),
        error_code = COALESCE(mo.error_code, p_reason)
    WHERE mo.user_id = p_user_id
      AND mo.operation_id::text = p_operation_id
      AND mo.status IN ('pending', 'uncertain', 'failed');

    UPDATE public.video_operations AS vo
    SET status = 'failed',
        completed_at = COALESCE(vo.completed_at, now())
    WHERE vo.user_id = p_user_id
      AND vo.operation_id::text = p_operation_id
      AND vo.status IN ('pending', 'failed');

    RETURN QUERY SELECT true, 'replayed', v_balance, v_debit, true;
    RETURN;
  END IF;

  -- Credit balance and ledger entry are atomic.
  UPDATE public.credit_accounts AS ca
  SET balance = ca.balance + v_debit
  WHERE ca.user_id = p_user_id
  RETURNING ca.balance INTO v_balance;

  INSERT INTO public.credit_ledger (
    user_id,
    delta,
    reason,
    reference_id,
    metadata
  )
  VALUES (
    p_user_id,
    v_debit,
    'execution_refund',
    v_refund_reference,
    jsonb_build_object(
      'operation_id', p_operation_id,
      'reason', p_reason,
      'credits_refunded', v_debit
    )
  );

  UPDATE public.magis_operations AS mo
  SET status = 'failed',
      completed_at = COALESCE(mo.completed_at, now()),
      error_code = COALESCE(mo.error_code, p_reason)
  WHERE mo.user_id = p_user_id
    AND mo.operation_id::text = p_operation_id
    AND mo.status IN ('pending', 'uncertain', 'failed');

  UPDATE public.video_operations AS vo
  SET status = 'failed',
      completed_at = COALESCE(vo.completed_at, now())
  WHERE vo.user_id = p_user_id
    AND vo.operation_id::text = p_operation_id
    AND vo.status IN ('pending', 'failed');

  RETURN QUERY SELECT true, 'refunded', v_balance, v_debit, false;
END;
$$;

REVOKE ALL
ON FUNCTION public.refund_execution_credits(uuid, text, text)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE
ON FUNCTION public.refund_execution_credits(uuid, text, text)
TO service_role;
