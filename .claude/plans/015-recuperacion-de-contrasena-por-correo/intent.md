# Recuperación de contraseña por correo: intención

Documentos relacionados: [specs.md](specs.md) · [plan.md](plan.md) · [tasks.md](tasks.md)

## Contexto

Esta documentación guía una implementación posterior. Escribirla no implementa nada.

Petición original del usuario (25-12-2026):

> «crea el plan SDD para habilitar el uso de correo para la recuperacion de contraseña»

Antecedente: el 21-12-2026 el usuario anotó como mejora que cada persona pueda restablecer su contraseña por sí misma con su correo, para que el correo tenga un uso. Surgió porque un colega olvidó la suya y hubo que restablecerla desde la consola de Keycloak por túnel SSH.

Según el plan 008, producción está en modo `oidc` desde el corte del 21-12-2026, con segundo factor (MFA) obligatorio y vuelta atrás a `local` posible hasta el 28-12-2026 (`.claude/plans/008-integracion-keycloak/tasks.md:19`).

## Problema

- Quien olvida la contraseña depende de un administrador. La guía lo dice así: «No hay recuperación por correo (el sistema no envía correos)» (`infra/PRODUCCION.md:652`).
- El realm tiene la recuperación apagada (`infra/keycloak/realm-cotorra.json:16`) y no hay ninguna configuración de SMTP en `infra/`.
- El correo no se verifica: el alta y la migración crean la cuenta con `emailVerified=true` sin comprobarlo (`api/src/SomosCotorra.Api/Auth/Idp/KeycloakAdminClient.cs:63-64` y `:82`). El usuario lo aceptó en el plan 008 porque «nada se fía del correo» (`.claude/plans/008-integracion-keycloak/intent.md:109`). La recuperación por correo cambia esa premisa si no se diseña con cuidado.
- La API no se entera de un cambio de contraseña hecho fuera de su propio flujo. Solo cierra sesiones cuando el cambio vuelve por su callback (`api/src/SomosCotorra.Api/Auth/Oidc/OidcCallback.cs:174-202`). Hoy ya pasa con un restablecimiento desde la consola: las sesiones antiguas de la app siguen vivas.

## Objetivo

Desde la pantalla de entrada, una persona que olvidó su contraseña pide un enlace por correo, confirma su segundo factor, elige una contraseña nueva y vuelve a entrar, sin ayuda de un administrador y sin que el correo por sí solo dé acceso a la cuenta.

## Resultado esperado

- Enlace «¿La olvidaste?» en la pantalla de entrada de Keycloak, con páginas y correo en español y con la marca Cotorra.
- Keycloak envía correo por un SMTP configurado solo por entorno, también en el realm de producción, que ya está importado.
- Tras restablecer la contraseña se cierran las demás sesiones de la app.
- Entorno local y e2e con un servidor de correo de prueba, sin enviar nada a Internet.
- Guía de producción con activación, comprobación y apagado de la función.

## Decisiones del usuario

El usuario pidió habilitar el correo para recuperar la contraseña, planificado con SDD (petición citada). Tras ver la propuesta, respondió el 25-12-2026:

> «acepto los valores propuestos, crea el worktree y guarda el plan»

Con esa respuesta quedan aceptadas:

- **D-01 Recuperación nativa de Keycloak, no una propia en la API.** Keycloak ya guarda la contraseña y el segundo factor, y trae el enlace firmado, su caducidad y las páginas. Una implementación propia obligaría a generar y guardar enlaces, a enviar correo desde la API y a que la contraseña pasara otra vez por ella. Comparación en [plan.md](plan.md), «Alternativas».
- **D-02 El correo solo no basta: el enlace pide además el segundo factor antes de cambiar la contraseña.** Quien solo controle el buzón no puede cambiar nada. Así se mantiene la idea del plan 008 («nada se fía del correo») sin tener que verificar los correos existentes.
- **D-03 Una cuenta sin segundo factor no puede recuperarse por correo; lo resuelve un administrador.** Son las cuentas que nunca completaron la primera entrada en Keycloak. Si el enlace bastara, el dueño de un buzón equivocado podría cambiar la contraseña, dar de alta su propio segundo factor y quedarse con la cuenta. Puede ser el caso que originó la petición: si el colega aún no había activado su app de autenticación, esta función no le habría servido.
- **D-05 No se verifican los correos existentes.** Con D-02 y D-03, un correo ajeno o mal escrito no da acceso: lo peor es que esa persona reciba un correo que no esperaba y que el titular no pueda recuperarse solo. `emailVerified` se queda como está y nada nuevo se fía de él.
- **D-07 Las sesiones antiguas de la app se cierran en 5 minutos como máximo.** La API detecta el cambio por la fecha de la credencial (`createdDate`), en la siguiente entrada o, a más tardar, en la siguiente reconciliación. Rota el sello, revoca los refresh y desconecta SignalR, igual que «cerrar todas las sesiones». También cubre los cambios hechos desde la consola.
- **D-08 Enlace válido 15 minutos.**
- **D-09 Límite por IP en el gateway: 10 envíos cada 15 minutos** en la ruta de recuperación, aparte del límite actual de formularios (20 por 60 s).
- **D-13 La función se publica apagada y se activa a mano con un script.** `resetPasswordAllowed` sigue en `false` en el JSON; el script la enciende y la apaga. Publicar la versión no cambia nada visible.
- **D-14 Activación en producción después del 28-12-2026.** Cada contraseña restablecida en Keycloak es una cuenta más que no podría entrar si se volviera a `local` (`infra/PRODUCCION.md:664-682`).
- **D-16 «¿La olvidaste?» va solo en la pantalla de Keycloak**, no en `/login` de la app, que en `oidc` solo tiene el botón «Entrar» (`web/src/pages/AuthPages.tsx:45-66`). Por eso no cambian las pruebas de la app que comprueban su ausencia (`web/src/components/AuthLayout.test.tsx:26`, `web/src/pages/AuthPages.test.tsx:36`).
- **D-17 Mailpit como servidor de correo de prueba**, solo en el compose de desarrollo y publicado en `127.0.0.1`. Es una imagen de terceros nueva.
- **Tipo de proveedor de correo:** un servicio transaccional con dominio propio, o el SMTP de los buzones del dominio si ya existen.

Riesgos residuales que se le expusieron antes de responder:

- no hay límite de envíos por cuenta, solo por IP: el correo va en el cuerpo de la petición y el gateway no lo ve, y se cree que Keycloak no trae ese límite (sin verificar);
- el tiempo de respuesta podría delatar si una cuenta existe;
- cerrar las sesiones no expulsa de las salas de voz.

**Sin decidir:** el proveedor concreto, el dominio y la dirección del remitente. Solo bloquea la activación (T-15 y T-16 de [tasks.md](tasks.md)).

## Decisiones por defecto

Propuestas por el plan que **no** se le plantearon expresamente al usuario. Se cambian si no encajan. Conservan la numeración original.

- **D-04 La recuperación nunca borra ni cambia segundos factores.** Quien pierde la contraseña y también el dispositivo usa un código de recuperación o pide `idp-admin mfa-reset` (`infra/PRODUCCION.md:650-662`).
- **D-06 Tras restablecer hay que volver a entrar** con la contraseña nueva y el segundo factor. No se abre sesión desde el enlace. La API ya rechaza cualquier entrada sin `acr` de nivel 2 (`OidcCallback.cs:81-87`). Coste: Keycloak rechaza un código TOTP repetido, así que quizá haya que esperar al siguiente (hasta 30 s).
- **D-10 Misma respuesta exista o no la cuenta:** «Si hay una cuenta con ese correo, recibirás un enlace». El enlace, además, es de un solo uso.
- **D-11 SMTP solo por entorno** (`SMTP_*` en `infra/.env`). La contraseña se lee del almacén (*vault*) de Keycloak, para que no acabe en su base ni en las copias, que no van cifradas. Si la prueba de concepto lo descarta, se guardará en el realm y se documentará.
- **D-12 El script es idempotente y la única definición del flujo**, `infra/keycloak/apply-recovery.sh`, tanto en local como en producción. Cambiar el JSON no cambia un realm ya importado (`infra/PRODUCCION.md:444-445`).
- **D-15 Solo modo `oidc`.** En `local` y `dual` no aparece y no se crea ninguna alternativa.
- **D-18 El correo no lleva el nombre visible, la dirección ni imágenes.** El nombre lo elige el usuario y podría usarse para colar texto engañoso.
- **D-19 Los correos nuevos tampoco se verifican**, ni en el registro ni al cambiar el correo de la cuenta. Vale el mismo razonamiento de D-05. Consecuencia: quien escriba mal su correo no podrá recuperarse solo.
- **D-20 Sin avisos por correo** del tipo «tu contraseña ha cambiado».

Este plan sustituye, solo en lo que afecta a la recuperación, a las decisiones D-20 y D-24 **del plan 008** («He olvidado mi contraseña» desactivado y «¿La olvidaste?» omitido) y a los criterios de `.claude/plans/008-integracion-keycloak/specs.md:62` y `:79`. El resto de la D-20 del 008 (sin `jboss-logging` y con los `WARN` silenciados) sigue vigente. Los documentos del 008 no se reescriben.

## Principios

- **El correo es un aviso, no una llave:** ningún paso concede acceso solo con el buzón.
- **La MFA no se debilita** en ningún camino.
- **Keycloak autentica; la API autoriza** y cierra sus propias sesiones.
- **Privacidad:** ni correos ni enlaces en los logs de Keycloak, Caddy, gateway o API. Los usuarios se identifican por su ID.
- **Secretos solo por entorno**, nunca en el repositorio, en el JSON del realm ni en argumentos de comandos.
- **Reversible sin desplegar:** apagar la función es un solo ajuste.
- **No se da por sabido el comportamiento de Keycloak 26.8.2:** lo que no está comprobado se marca «sin verificar» y se prueba antes de construir encima.

## Fuera de alcance

- Recuperar o restablecer la MFA por correo.
- Verificar los correos existentes, los del registro o los del cambio de correo (D-05, D-19).
- Avisos por correo (contraseña cambiada, correo cambiado, inicio de sesión nuevo) y cualquier otro uso del correo (D-20).
- Entrar con un enlace o un código enviados por correo.
- Recuperación en los modos `local` y `dual`.
- Retirar el modo `local` (incremento 7 del plan 008).
- Expulsar de LiveKit a quien esté en una sala de voz al cerrar sus sesiones: hoy tampoco lo hacen «cerrar todas las sesiones» ni el cambio de contraseña (`AccountEndpoints.cs:167` y `:182`).
- Servidor de correo propio en el VPS.
- Cambios en `desktop/`.

## Referencias

- Integración de Keycloak: `.claude/plans/008-integracion-keycloak/` (sus decisiones D-03, D-09, D-11, D-19, D-20, D-24, D-37, D-39 y la decisión 20; `poc.md`, P4, P9, P11 y P12).
- Plan 007, política e indicador de fortaleza: `.claude/plans/007-requisitos-de-contrasena/`.
- Gateway: `.claude/plans/005-api-gateway/`.
- Producción: `infra/PRODUCCION.md`. Local: `infra/DESARROLLO-LOCAL.md`. Contrato: `docs/referencia.md`.
- Convenciones y política de PII: `AGENTS.md`. Pruebas de la API: `.claude/skills/pruebas-api/SKILL.md`.
