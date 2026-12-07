# Registro de Decisiones Arquitectónicas — MAGIS

## MAGIS-001: Identidad de intención mediante X-Request-Id

**Contexto:** Los reintentos de red pueden provocar ejecuciones y débitos duplicados.

**Decisión:** El cliente envía un UUID v4 en `X-Request-Id`. El servidor resuelve la identidad junto con el usuario y la capacidad, y asigna un `operation_id` a cada ejecución.

**Consecuencia:** Los reintentos de una misma intención pueden recuperar la operación existente. La protección financiera depende también de la integración transaccional con `credit_ledger`.

## MAGIS-002: Tratamiento conservador de operaciones inciertas

**Contexto:** Un proveedor puede aceptar una solicitud aunque el servidor no reciba su respuesta.

**Decisión:** Una operación cuyo resultado no pueda determinarse debe conservar el estado `uncertain` y sus créditos reservados hasta su conciliación.

**Consecuencia:** Se reduce el riesgo de reembolsar una operación que sí fue ejecutada. Se requiere un procedimiento verificable de conciliación.

## MAGIS-003: Ciclos de vida separados para vídeo y operaciones generales

**Contexto:** La generación de vídeo tiene un ciclo de vida asíncrono distinto al de las operaciones cortas.

**Decisión:** Mantener `video_operations` para el flujo especializado y `magis_operations` para las demás capacidades.

**Consecuencia:** Se separan responsabilidades y estados. La compatibilidad y seguridad de la transición deben verificarse antes de aplicar cambios en producción.

## MAGIS-004: Separación de variables públicas y privadas

**Contexto:** Las variables `VITE_` pueden incorporarse al bundle del navegador.

**Decisión:** Reservar el prefijo `VITE_` para valores deliberadamente públicos. Las claves secretas deben existir exclusivamente en el entorno servidor.

**Consecuencia:** La separación reduce la exposición accidental. La ausencia de secretos en el bundle debe comprobarse mediante inspección del artefacto de compilación.
