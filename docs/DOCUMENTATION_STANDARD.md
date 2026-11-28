# Estándar de documentación — SystemDecode

## Principio

La documentación debe describir el comportamiento observable y vigente del código. No debe convertir intenciones, planes o hipótesis en funcionalidades existentes.

## 1. Docstrings y JSDoc

Documentar funciones, clases, tipos y constantes exportadas cuando su contrato no sea obvio. Usar JSDoc compatible con TypeScript y JavaScript:

```ts
/**
 * Calcula la raíz digital de un entero positivo seguro.
 *
 * @param value - Entero que se reducirá mediante congruencia módulo 9.
 * @returns Raíz digital entre 1 y 9; devuelve 0 para entradas no admitidas.
 * @throws No lanza excepciones; representa entradas no válidas con 0.
 */
export function digitalRoot(value: number): number {
  // ...
}
```

Cada docstring de función pública debe cubrir:
- Propósito y límites.
- Parámetros y restricciones.
- Valor de retorno.
- Excepciones o errores relevantes.
- Efectos secundarios, llamadas externas y mutaciones.
- Complejidad cuando sea relevante para rendimiento.

Para endpoints, documentar método HTTP, autenticación, autorización, esquema de entrada, respuesta, errores, límites, costes y dependencias externas. Nunca documentar secretos ni valores sensibles.

## 2. Documentación generada

La referencia de API se genera con el script `pnpm docs:generate`. El generador inspecciona declaraciones exportadas de `src/`, `api/` y `lib/`, incorpora comentarios JSDoc disponibles y marca las declaraciones sin documentación.

La referencia generada es un artefacto; no sustituye a:
- README y onboarding escritos para personas.
- Diagramas de arquitectura revisados.
- Runbooks y procedimientos de incidentes.
- Contratos de API y decisiones arquitectónicas.

## 3. Qué se actualiza en cada cambio

| Cambio | Documento que debe revisarse |
|---|---|
| Nueva función pública o cambio de contrato | JSDoc y referencia API |
| Nuevo endpoint o cambio HTTP | Contrato de API y seguridad |
| Nueva variable de entorno | README y onboarding |
| Nueva migración o tabla | Arquitectura de datos y procedimiento de migración |
| Cambio de proveedor externo | Arquitectura, costes, fallos y configuración |
| Cambio de despliegue | Guía de release y rollback |
| Cambio de flujo de usuario | Guía de producto / usuario |
| Incidente o riesgo nuevo | Runbook y registro de riesgos |

## 4. Reglas de calidad

- No afirmar que una integración está activa solo porque existe código.
- Diferenciar `Implementado`, `Configurado`, `Validado` y `Operativo`.
- Cada afirmación operativa debe tener evidencia reproducible.
- Usar nombres y rutas reales; eliminar instrucciones obsoletas.
- Mantener ejemplos ejecutables y sin credenciales reales.
- No copiar documentación generada manualmente.
- Evitar duplicar la misma explicación en varios archivos; enlazar la fuente canónica.

## 5. Calidad automatizada

El workflow de documentación:
1. Instala dependencias desde el lockfile.
2. Genera el índice de API y su cobertura de docstrings.
3. Ejecuta pruebas.
4. Ejecuta build.
5. Publica la documentación generada como artefacto del workflow.

La automatización detecta documentación ausente, pero no puede decidir si una explicación es semánticamente correcta. La revisión humana del PR sigue siendo obligatoria.
