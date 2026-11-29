# CM-MAGIS-ECON-001 — Instrumentación económica por operación

**Estado:** diseño aprobado para implementación en rama aislada  
**Base auditada:** `main` @ `414338492d250165e435061a532a55f48bb7d025`  
**Rama:** `feat/magis-economic-instrumentation`  
**Alcance:** instrumentación server-side y conciliación económica. No autoriza despliegue ni cambios en producción.

## 1. Objetivo

Registrar el consumo real de cada llamada a proveedor de IA y relacionarlo con la operación MAGIS, el débito/reembolso de créditos y la compra que financia el saldo. La medición debe distinguir costes verificados, costes estimados y costes aún desconocidos.

## 2. Fuentes de verdad existentes

- `credit_ledger`: movimientos de créditos. No duplicar ni reemplazar.
- `purchases`: compras y datos de cobro. No asumir que el importe de una compra equivale a ingreso reconocido de una ejecución.
- `operation_feedback`: métricas actuales de feedback/vídeo; no es un libro económico autoritativo.
- `video_operations` y `catedralx_operations`: trazabilidad de operaciones especializadas.
- `lib/commercial.js`: autorización, débito y reembolso server-side.

## 3. Nuevo evento propuesto

Nombre lógico: `provider_usage_events`.

Una fila representa una invocación concreta al proveedor; una operación puede producir varias filas por reintentos o por uso de más de un proveedor.

Campos mínimos:

| Campo | Tipo conceptual | Regla |
|---|---|---|
| id | uuid | PK, generado en servidor |
| event_key | text | obligatorio, único e idempotente |
| operation_id | text | identificador de operación MAGIS |
| request_id | text | correlación de solicitud |
| user_id | uuid | propietario; no aceptar desde payload sin validar |
| capability | text | capacidad ejecutada |
| provider | text | proveedor real seleccionado |
| model | text | modelo real seleccionado |
| attempt | integer | >= 1 |
| status | text | started, succeeded, failed, unknown |
| input_tokens | bigint | nullable, >= 0 |
| output_tokens | bigint | nullable, >= 0 |
| cached_input_tokens | bigint | nullable, >= 0 |
| provider_duration_ms | bigint | nullable, >= 0 |
| input_cost_micros | bigint | nullable, >= 0 |
| output_cost_micros | bigint | nullable, >= 0 |
| other_cost_micros | bigint | nullable, >= 0 |
| currency | text | ISO 4217; nullable si coste desconocido |
| cost_basis | text | actual, provider_reported, estimated, unknown |
| pricing_version | text | nullable |
| provider_request_id | text | nullable; identificador del proveedor |
| error_code | text | nullable, sin secretos |
| metadata | jsonb | datos técnicos permitidos, sin prompts ni PII innecesaria |
| created_at | timestamptz | generado en servidor |

Coste total derivado: suma de los tres campos de coste cuando todos los componentes aplicables estén conocidos. Un coste desconocido debe permanecer NULL, nunca convertirse en cero.

## 4. Seguridad y privacidad

- Habilitar RLS.
- Revocar permisos de tabla a PUBLIC, anon y authenticated.
- Otorgar acceso de escritura/lectura solo a service_role desde backend.
- No crear políticas de lectura para usuarios finales en esta primera fase.
- No exponer service_role ni claves privadas al navegador.
- No almacenar prompts, respuestas completas, tokens de acceso, secretos ni datos personales no necesarios.
- Usar `search_path = ''` en cualquier función SECURITY DEFINER futura y limitar EXECUTE explícitamente.
- Añadir índices para operation_id, user_id + created_at, provider + model + created_at y un índice único de event_key.
- Evitar FK a tablas de operación específicas porque las operaciones actuales tienen esquemas distintos; mantener correlación lógica y validar en backend.

## 5. Integración server-side

Instrumentar el punto común de ejecución cuando exista una interfaz común segura; en caso contrario, añadir adaptadores pequeños por proveedor. No inferir el modelo desde el nombre de la capacidad: registrar el modelo que el router realmente seleccionó.

Cada llamada debe:
1. generar event_key estable para ese intento;
2. registrar inicio o, como mínimo, resultado final si no se puede registrar inicio;
3. capturar proveedor/modelo reales;
4. capturar tokens y duración cuando el proveedor los entregue;
5. calcular coste solo con tarifa versionada y unidades verificables;
6. registrar fallo sin guardar secretos;
7. preservar la diferencia entre fallo del proveedor, timeout y fallo al persistir el evento.

Los reintentos deben generar eventos separados con attempt distinto. No actualizar un evento de una llamada anterior para representar otra invocación.

## 6. Tarifario

No codificar precios inventados. Crear un catálogo versionado solo después de obtener precios vigentes y unidades de facturación de cada proveedor.

Cada tarifa debe indicar:
- proveedor y modelo;
- modalidad de unidad (por millón de tokens, segundo, imagen, minuto u otra);
- precio y moneda;
- vigencia desde/hasta;
- URL o referencia documental de la fuente;
- fecha de verificación.

Si no hay datos suficientes, guardar coste NULL y cost_basis='unknown'. Si se usa tarifa pública sin factura del proveedor, marcar cost_basis='estimated' o 'provider_reported', según corresponda.

## 7. Conciliación

- Créditos: `credit_ledger` es la autoridad.
- Cobros: `purchases` y Stripe son la autoridad del importe pagado.
- Costes: `provider_usage_events` es la fuente de consumo por invocación.
- Reembolsos de créditos no eliminan ni alteran costes de proveedor ya incurridos.
- Ingreso por operación se calculará mediante una política explícita de asignación de créditos pagados/gratuitos y devoluciones. No reconocer el valor nominal de créditos gratuitos como ingreso.
- No calcular margen definitivo mientras falten comisiones, impuestos, costes de infraestructura y regla contable de reconocimiento.

## 8. Indicadores de primera versión

- coste medido por operación, proveedor, modelo y capacidad;
- porcentaje de eventos con coste conocido;
- créditos debitados y reembolsados;
- tasa de éxito/fallo/reintento;
- latencia p50/p95;
- coste por resultado completado;
- margen solo cuando el ingreso atribuible y todos los costes relevantes estén conciliados.

## 9. Criterios de aceptación

1. RLS activado y ningún acceso directo desde anon/authenticated.
2. service_role puede insertar eventos desde backend.
3. event_key evita duplicados.
4. Una operación con dos proveedores produce dos eventos correlacionados.
5. Reintentos generan eventos distintos.
6. Coste desconocido queda NULL, no cero.
7. Tarifas tienen versión, moneda, vigencia y fuente.
8. Fallos y timeouts quedan registrados sin secretos.
9. Las pruebas verifican que el ledger existente no cambia semántica.
10. CI, pruebas y build pasan antes de solicitar merge.

## 10. Límites de esta entrega

Este documento no aplica migraciones, no conecta ni modifica un proyecto Supabase, no cambia datos de producción, no configura tarifas, no realiza despliegues y no declara ingresos ni márgenes reales.

La migración SQL debe generarse desde el repositorio local mediante `supabase migration new provider_usage_events`, probarse en la base local y revisarse antes de incorporarse a esta rama. No aplicar directamente a producción.

## 11. Mapa de ejecución verificado en código

Inspección de solo lectura de `api/gemini.js`, `api/live-token.js` y `lib/provider-config.js` en la rama de esta PR. Este mapa refleja llamadas observadas en el código; no acredita consumo, facturación ni funcionamiento en producción.

| Capacidad | Endpoint / llamada observada | Proveedor | Modelo configurado |
|---|---|---|---|
| text | `api/gemini.js` → `groq.chat.completions.create` | Groq | `llama-3.3-70b-versatile` |
| thinking | `api/gemini.js` → `groq.chat.completions.create` | Groq | `deepseek-r1-distill-llama-70b` |
| search | `api/gemini.js` → `ai.models.generateContent` + Google Search grounding | Gemini | `gemini-2.5-flash` |
| image | `api/gemini.js` → REST `/v1beta/interactions` | Gemini | `gemini-3.1-flash-image` |
| speech | `api/gemini.js` → REST `/openai/v1/audio/speech` | Groq | `playai-tts` |
| videoStart | `api/gemini.js` → `ai.models.generateVideos` | Gemini | `veo-3.1-generate-preview` |
| videoAnalysis | `api/gemini.js` → `ai.models.generateContent` | Gemini | `gemini-2.5-flash` |
| live | `api/live-token.js` → REST `/v1beta/auth_tokens` | Gemini | `gemini-3.8-live` |

### Hallazgos que condicionan la implementación

1. `providerForAction()` solo clasifica `text`, `thinking` y `speech` como Groq; las demás acciones del endpoint principal se enrutan a Gemini. La capacidad `live` se ejecuta en otro endpoint y no pasa por ese router.
2. `videoStatus` consulta `ai.operations.getVideosOperation()` y no debita créditos en esa petición. Debe modelarse como evento de sondeo separado o excluirse del coste facturable de generación hasta verificar si el proveedor cobra esas consultas.
3. `api/gemini.js` genera un `operationId` por petición facturable y lo reutiliza para el débito y eventual reembolso. Para múltiples llamadas al proveedor dentro de una operación, el evento necesita su propio `event_key` y `attempt`; no debe reutilizarse `operationId` como clave única del evento.
4. `api/live-token.js` crea su propio `operationId`, debita créditos y llama al endpoint de emisión de token. La emisión del token no demuestra que el navegador haya obtenido permiso de micrófono ni que una sesión Live haya comenzado o terminado.
5. Los manejadores actuales devuelven resultados funcionales, pero no propagan de forma uniforme metadatos de uso del proveedor. La instrumentación deberá capturar esos metadatos en el límite de cada llamada, sin guardar prompts, audio, imágenes, vídeos ni secretos.
6. `lib/commercial.js` ya dispone de `createServiceClient()`; la futura escritura del evento debe ser exclusivamente server-side y no modificar la semántica de `credit_ledger`, `consume_credits` ni `refund_execution_credits`.

### Orden de implementación derivado

- A. Definir un helper server-side de registro que reciba proveedor, modelo, capacidad, intento, estado y métricas opcionales; el fallo de observabilidad no debe provocar un segundo débito ni convertir un resultado exitoso del proveedor en un fallo comercial.
- B. Instrumentar primero text, thinking, search, image y speech, que tienen una llamada de proveedor identificable por petición.
- C. Instrumentar videoStart y videoAnalysis, distinguiendo inicio, sondeo, finalización y reintentos.
- D. Instrumentar live-token como evento de emisión; no atribuir duración ni coste de sesión sin telemetría posterior.
- E. Añadir migración y pruebas de integración únicamente cuando exista una base no productiva activa. No desplegar ni aplicar cambios a producción.

