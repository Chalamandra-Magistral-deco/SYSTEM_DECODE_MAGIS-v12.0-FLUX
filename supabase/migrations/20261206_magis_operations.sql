-- ============================================================
-- MAGIS_OPERATIONS — Seguimiento unificado de ciclo de vida
-- ============================================================
-- Propósito: Registrar el ciclo de vida de cada ejecución
-- Relación: magis_operations.operation_id = credit_ledger.reference_id
-- NO contiene lógica financiera — credit_ledger sigue siendo la autoridad
-- ============================================================

CREATE TABLE IF NOT EXISTS public.magis_operations (
  operation_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id          text NOT NULL,
  user_id             uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  capability          text NOT NULL,
  status              text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'complete', 'failed', 'uncertain', 'cancelled')
  ),
  result_payload      jsonb,
  error_code          text,
  started_at          timestamptz NOT NULL DEFAULT now(),
  completed_at        timestamptz,

  -- No hay restricción UNIQUE entre request_id y operation_id
  -- Un request_id puede tener múltiples operation_id a lo largo del tiempo
  CONSTRAINT request_id_no_duplicate_enforcement CHECK (length(request_id) > 0)
);

-- Índices para rendimiento de consultas
CREATE INDEX IF NOT EXISTS magis_operations_user_started_idx
  ON public.magis_operations (user_id, started_at DESC);

CREATE INDEX IF NOT EXISTS magis_operations_request_id_idx
  ON public.magis_operations (request_id);

CREATE INDEX IF NOT EXISTS magis_operations_status_idx
  ON public.magis_operations (status, started_at DESC);

-- Seguridad: igual que catedralx_operations — solo service_role accede
ALTER TABLE public.magis_operations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.magis_operations FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.magis_operations TO service_role;

COMMENT ON TABLE public.magis_operations IS
  'Seguimiento de ciclo de vida de operaciones. NO es tabla financiera.';

COMMENT ON COLUMN public.magis_operations.operation_id IS
  'Identificador de ejecución — vinculado a credit_ledger.reference_id';

COMMENT ON COLUMN public.magis_operations.request_id IS
  'Identificador de intención del cliente — puede tener múltiples ejecuciones';

-- ============================================================
-- MAGIS: Resolución atómica de operaciones por intención
-- ============================================================

CREATE OR REPLACE FUNCTION public.resolve_magis_operation(
  p_user_id uuid,
  p_request_id text,
  p_capability text
)
RETURNS TABLE (
  operation_id uuid,
  status text,
  is_new boolean,
  result_payload jsonb,
  error_code text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing public.magis_operations%ROWTYPE;
  v_new public.magis_operations%ROWTYPE;
  v_lock_key text;
BEGIN
  IF p_user_id IS NULL
     OR p_request_id IS NULL
     OR length(trim(p_request_id)) = 0
     OR p_capability IS NULL
     OR length(trim(p_capability)) = 0 THEN
    RAISE EXCEPTION 'Invalid operation identity';
  END IF;

  v_lock_key := p_user_id::text || ':' ||
                p_capability || ':' || p_request_id;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_lock_key, 0));

  SELECT *
  INTO v_existing
  FROM public.magis_operations
  WHERE user_id = p_user_id
    AND request_id = p_request_id
    AND capability = p_capability
  ORDER BY started_at DESC, operation_id DESC
  LIMIT 1;

  IF FOUND AND v_existing.status IN (
    'pending', 'uncertain', 'complete'
  ) THEN
    RETURN QUERY SELECT
      v_existing.operation_id,
      v_existing.status,
      false,
      v_existing.result_payload,
      v_existing.error_code;
    RETURN;
  END IF;

  INSERT INTO public.magis_operations (
    request_id,
    user_id,
    capability,
    status
  )
  VALUES (
    p_request_id,
    p_user_id,
    p_capability,
    'pending'
  )
  RETURNING * INTO v_new;

  RETURN QUERY SELECT
    v_new.operation_id,
    v_new.status,
    true,
    v_new.result_payload,
    v_new.error_code;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_magis_operation(uuid, text, text)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.resolve_magis_operation(uuid, text, text)
  TO service_role;
