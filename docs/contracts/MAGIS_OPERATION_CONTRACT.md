# MAGIS_OPERATION_CONTRACT — v1.1
> Fecha: 2026-12-06 · Estado: Corregido · Autoridad: Implementación

---

## I. DEFINICIONES FUNDAMENTALES

request_id  → Intención del usuario, generado en cliente, inmutable
operation_id → Ejecución del servidor, generado en cada ejecución

Relación: 1 request_id → 0..N operation_id

---

## II. ESTADOS

pending | complete | failed | uncertain | cancelled

Transiciones:
pending   → complete | failed | uncertain | cancelled
uncertain → complete | failed
complete/failed/cancelled → inmutable

---

## III. REGLAS DE REINTENTO

- Mismo request_id mientras pending → devolver mismo operation_id
- Mismo request_id tras complete → devolver resultado, sin cobro
- Mismo request_id tras failed → nuevo operation_id, mismo request_id
- Solicitudes concurrentes → todas reciben el mismo operation_id, 1 solo débito

---

## IV. RESPONSABILIDADES

Servidor: resuelve identidad, decide cobro, usa credit_ledger
Cliente: genera y envía X-Request-Id, nunca decide cobros

Tablas intocadas: credit_ledger, video_operations, catedralx_operations
Nueva tabla: magis_operations → solo seguimiento de estado, sin campos financieros
