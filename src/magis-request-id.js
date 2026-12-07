// ============================================================
// MAGIS — Gestión de Identidad de Operación (Cliente)
// ============================================================

/**
 * Genera un nuevo requestId para una intención de usuario
 * El mismo requestId debe usarse en reintentos de la MISMA operación
 */
export function createRequestId() {
  return crypto.randomUUID();
}

/**
 * Añade el encabezado X-Request-Id a las opciones de fetch
 * requestId — identifica la INTENCIÓN del usuario
 */
export function withRequestId(options = {}, requestId) {
  return {
    ...options,
    headers: {
      ...options.headers,
      "X-Request-Id": requestId,
    },
  };
}
