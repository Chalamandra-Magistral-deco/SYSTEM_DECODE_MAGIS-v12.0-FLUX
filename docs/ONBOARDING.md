# SystemDecode / MAGIS — Guía de onboarding

> Guía operativa basada en la estructura y los flujos documentados del repositorio. Los servicios externos requieren credenciales y configuración propias; clonar el repositorio no habilita producción.

## 1. Qué es el proyecto

SystemDecode (MAGIS v12.0 FLUX) es una aplicación web multimodal de Chalamandra Magistral. La interfaz es una SPA React + TypeScript + Vite; las rutas de servidor se ejecutan como funciones de Vercel. Supabase gestiona autenticación, perfiles y créditos. Los proveedores de IA se invocan desde el servidor.

## 2. Mapa de lectura recomendado

1. `README.md`: requisitos, configuración y comandos.
2. `src/main.tsx` y `src/App.tsx`: arranque y composición de la aplicación.
3. `src/services/`: comunicación del navegador con API y Supabase.
4. `api/`: límites de confianza y endpoints serverless.
5. `lib/commercial.js`: autenticación, créditos y operaciones comerciales compartidas.
6. `supabase/migrations/`: evolución del esquema de datos.
7. `vercel.json`: configuración de despliegue y cabeceras.
8. `src/domain/`: reglas de dominio que deben permanecer independientes de la interfaz.

## 3. Requisitos locales

- Node.js compatible con las dependencias instaladas (usar Node 20 o superior).
- pnpm.
- Acceso al repositorio.
- Para probar integración real: proyecto Supabase y credenciales de los proveedores que se quieran habilitar.

Comprobar versiones:

```bash
node --version
pnpm --version
```

## 4. Instalar y ejecutar

```bash
pnpm install --frozen-lockfile
pnpm dev
```

Vite sirve la interfaz en `http://localhost:3000`. El servidor Vite no emula las funciones de `api/`; por tanto, la ejecución local de la SPA no equivale a probar los endpoints serverless.

## 5. Variables de entorno

### Cliente (públicas)

| Variable | Uso |
|---|---|
| `VITE_SUPABASE_URL` | URL del proyecto Supabase |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Clave publicable de Supabase |

### Servidor (secretas)

| Variable | Uso |
|---|---|
| `SUPABASE_URL` | URL del proyecto Supabase |
| `SUPABASE_PUBLISHABLE_KEY` | Verificación de sesiones desde servidor |
| `SUPABASE_SECRET_KEY` | Operaciones privilegiadas de servidor |
| `GEMINI_API_KEY` | Operaciones Gemini/Veo |
| `GROQ_API_KEY` | Operaciones Groq |
| `STRIPE_SECRET_KEY` | Checkout, si se habilita |
| `STRIPE_WEBHOOK_SECRET` | Verificación de webhooks, si se habilita |
| `MAGIS_APP_URL` | URL HTTPS de retorno de Checkout |
| `STRIPE_PRICE_<PLAN_CODE>` | Price ID por plan habilitado |

Nunca incluir claves secretas en variables `VITE_*`, código de navegador, commits, capturas o logs. No copiar valores reales de producción a archivos de ejemplo.

## 6. Flujo de una solicitud protegida

```text
Componente UI
  -> src/services/*
  -> authenticatedFetch()
  -> /api/*
  -> authorizeRequest()
  -> validación y autorización de créditos
  -> proveedor externo
  -> respuesta normalizada
  -> UI
```

No crear llamadas directas desde componentes a proveedores que requieran claves privadas. Mantener la autorización y el débito de créditos en el servidor.

## 7. Comandos de trabajo

| Comando | Resultado |
|---|---|
| `pnpm dev` | Servidor de desarrollo Vite |
| `pnpm test` | Suite Vitest |
| `pnpm build` | Build de producción |
| `pnpm preview` | Vista previa del build |
| `pnpm docs:generate` | Genera referencia API desde declaraciones exportadas y JSDoc |

Secuencia mínima antes de abrir un PR:

```bash
pnpm test
pnpm build
pnpm docs:generate
```

## 8. Cómo añadir o cambiar una funcionalidad

1. Identificar el módulo de dominio y el flujo existente.
2. Documentar contratos, entradas, salidas, errores y efectos secundarios.
3. Implementar en la capa correcta: dominio, servicio de cliente o endpoint de servidor.
4. Añadir pruebas para comportamiento normal, entradas inválidas y fallos de dependencias.
5. Actualizar README o guías si cambia la instalación, configuración, operación o arquitectura.
6. Ejecutar pruebas, build y generación documental.
7. Abrir PR con riesgos, migraciones y evidencia de validación.

## 9. Diagnóstico rápido

- **La interfaz carga, pero /api devuelve error:** el servidor Vite no ejecuta las funciones de Vercel; prueba en entorno Vercel y verifica variables server-side.
- **Supabase no conecta:** comprobar URL, clave publicable, Auth, dominios de redirección y migraciones aplicadas.
- **Operación IA devuelve 503:** comprobar credenciales del proveedor requerido y configuración server-side.
- **Checkout no aparece:** verificar planes activos, Price IDs, claves Stripe y URL HTTPS.
- **Créditos no coinciden:** revisar RPC de consumo/reembolso y registros de operaciones; no ajustar saldos manualmente sin evidencia.

## 10. Límites de esta guía

Esta guía describe el repositorio y sus contratos documentados. No confirma que los secretos estén configurados, que Supabase tenga las migraciones aplicadas, que Stripe procese pagos, ni que un despliegue esté activo. Esas condiciones se verifican en los entornos autorizados.
