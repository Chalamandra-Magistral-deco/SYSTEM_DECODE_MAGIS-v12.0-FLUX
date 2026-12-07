-- MAGIS: atomic operation resolution and credit debit.
-- The advisory lock acquired by resolve_magis_operation remains held
-- until this outer transaction commits or rolls back.

CREATE OR REPLACE FUNCTION public.start_magis_operation(
  p_user_id uuid,
  p_request_id text,
  p_capability text,
  p_credits_required integer
)
RETURNS TABLE (
  operation_id uuid,
  status text,
  is_new boolean,
  should_execute boolean,
  result_payload jsonb,
  error_code text,
  allowed boolean,
  credit_status text,
  balance integer,
  credits_consumed integer,
  replayed boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operation record;
  v_credit record;
  v_existing_delta integer;
  v_has_debit boolean := false;
  v_should_charge boolean := false;
BEGIN
  IF p_user_id IS NULL
     OR p_request_id IS NULL
     OR length(trim(p_request_id)) = 0
     OR p_capability IS NULL
     OR length(trim(p_capability)) = 0
     OR p_credits_required IS NULL
     OR p_credits_required <= 0 THEN
    RAISE EXCEPTION 'INVALID_MAGIS_OPERATION_REQUEST';
  END IF;

  SELECT *
  INTO v_operation
  FROM public.resolve_magis_operation(
    p_user_id,
    p_request_id,
    p_capability
  );

  IF NOT FOUND THEN
    RAISE EXCEPTION 'MAGIS_OPERATION_RESOLUTION_FAILED';
  END IF;

  IF v_operation.status = 'pending' THEN
    IF v_operation.is_new THEN
      v_should_charge := true;
    ELSE
      SELECT cl.delta
      INTO v_existing_delta
      FROM public.credit_ledger AS cl
      WHERE cl.user_id = p_user_id
        AND cl.reason = 'execution_debit'
        AND cl.reference_id = v_operation.operation_id::text
      LIMIT 1;

      v_has_debit := FOUND;

      IF v_has_debit THEN
        IF v_existing_delta <> -p_credits_required THEN
          RAISE EXCEPTION 'OPERATION_CREDIT_MISMATCH';
        END IF;
      ELSE
        v_should_charge := true;
      END IF;
    END IF;
  END IF;

  IF v_should_charge THEN
    SELECT *
    INTO v_credit
    FROM public.consume_credits(
      p_user_id,
      v_operation.operation_id::text,
      p_capability,
      p_credits_required
    );

    IF NOT FOUND THEN
      RAISE EXCEPTION 'MAGIS_CREDIT_CONSUMPTION_RETURNED_NO_RESULT';
    END IF;

    IF NOT v_credit.allowed THEN
      UPDATE public.magis_operations AS mo
      SET
        status = 'failed',
        error_code = v_credit.status,
        completed_at = now()
      WHERE mo.operation_id = v_operation.operation_id
        AND mo.user_id = p_user_id
        AND mo.status = 'pending';

      RETURN QUERY SELECT
        v_operation.operation_id,
        'failed'::text,
        v_operation.is_new,
        false,
        NULL::jsonb,
        v_credit.status::text,
        false,
        v_credit.status::text,
        v_credit.balance,
        0,
        false;

      RETURN;
    END IF;

    RETURN QUERY SELECT
      v_operation.operation_id,
      'pending'::text,
      v_operation.is_new,
      true,
      v_operation.result_payload,
      v_operation.error_code,
      true,
      v_credit.status::text,
      v_credit.balance,
      v_credit.credits_consumed,
      v_credit.replayed;

    RETURN;
  END IF;

  -- Existing pending operations with a debit must not be executed again.
  -- Uncertain operations must be reconciled, never blindly retried.
  -- Completed operations return their stored result.
  RETURN QUERY SELECT
    v_operation.operation_id,
    v_operation.status::text,
    false,
    false,
    v_operation.result_payload,
    v_operation.error_code,
    true,
    'not_attempted'::text,
    NULL::integer,
    0,
    true;
END;
$$;

REVOKE ALL
ON FUNCTION public.start_magis_operation(uuid, text, text, integer)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE
ON FUNCTION public.start_magis_operation(uuid, text, text, integer)
TO service_role;
