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
