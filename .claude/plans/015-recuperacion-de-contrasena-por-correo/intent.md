# Recuperación de contraseña por correo: intención

Documentos relacionados: [specs.md](specs.md) · [plan.md](plan.md) · [tasks.md](tasks.md) · [poc.md](poc.md)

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
- La API no se entera de un cambio de contraseña hecho fuera de su propio flujo. Solo cierra sesiones cuando el cambio vuelve por su callback (`api/src/SomosCotorra.Api/Auth/Oidc/OidcCallback.cs:174-202`, en `da6bdf3`). Pasa también con un restablecimiento desde la consola: las sesiones antiguas de la app siguen vivas. Lo corrige el incremento 1.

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
- **D-07 Las sesiones antiguas de la app se cierran en 5 minutos como máximo.** La API detecta el cambio por la fecha de la credencial (`createdDate`), en la siguiente entrada o, a más tardar, en la siguiente reconciliación. Rota el sello, revoca los refresh y desconecta SignalR, igual que «cerrar todas las sesiones». También cubre los cambios hechos desde la consola. El plazo se alarga si Keycloak no responde, y tiene las excepciones de D-23 y D-24.
- **D-08 Enlace válido 15 minutos.**
- **D-09 Límite por IP en el gateway: 10 cada 15 minutos** en la ruta de recuperación, aparte del límite actual de formularios (20 por 60 s). Qué peticiones cuentan se decidió el 26-12-2026 (más abajo).
- **D-13 La función se publica apagada y se activa a mano con un script.** `resetPasswordAllowed` sigue en `false` en el JSON; el script la enciende y la apaga. Publicar la versión no cambia nada visible. Desde el 27-12-2026 ese script es un comando de la API (D-27); lo demás no cambia.
- **D-14 Activación en producción después del 28-12-2026.** Cada contraseña restablecida en Keycloak es una cuenta más que no podría entrar si se volviera a `local` (`infra/PRODUCCION.md:664-682`).
- **D-16 «¿La olvidaste?» va solo en la pantalla de Keycloak**, no en `/login` de la app, que en `oidc` solo tiene el botón «Entrar» (`web/src/pages/AuthPages.tsx:45-66`). Por eso no cambian las pruebas de la app que comprueban su ausencia (`web/src/components/AuthLayout.test.tsx:26`, `web/src/pages/AuthPages.test.tsx:36`).
- **D-17 Mailpit como servidor de correo de prueba**, solo en el compose de desarrollo y publicado en `127.0.0.1`. Es una imagen de terceros nueva.
- **Tipo de proveedor de correo:** un servicio transaccional con dominio propio, o el SMTP de los buzones del dominio si ya existen.

Riesgos residuales que se le expusieron antes de responder:

- no hay límite de envíos por cuenta, solo por IP: el correo va en el cuerpo de la petición y el gateway no lo ve. La prueba de concepto lo confirmó: Keycloak envió 40 correos seguidos a la misma cuenta ([poc.md](poc.md), Q10);
- el tiempo de respuesta podría delatar si una cuenta existe (medido en Q7; ver D-22);
- cerrar las sesiones no expulsa de las salas de voz.

### Tras la prueba de concepto (26-12-2026)

Con los resultados de [poc.md](poc.md) se le preguntó:

> «¿Das el visto bueno a los resultados y aceptas las tres recomendaciones: contar también las recargas en el límite, quitar las trazas de excepción de los logs de Keycloak y asumir los riesgos residuales?»

Respondió:

> «acepto las tres recomendaciones, actualiza el plan y cierra T-02»

Con esa respuesta da el visto bueno a los resultados (T-02) y quedan aceptadas:

- **D-09, ampliada: el límite cuenta todos los métodos, también los `GET`**, con el mismo tope de 10 cada 15 minutos por IP. Recargar la página de recuperación reenvía el correo sin otro `POST`. Se le explicó que:
  - permite 2 o 3 recuperaciones completas por IP en ese plazo;
  - aun así pueden salir unos 9 correos cada 15 minutos por IP;
  - el tope diario del proveedor sigue siendo necesario.
- **D-21 Los logs de Keycloak salen sin trazas de excepción**, con `QUARKUS_LOG_CONSOLE_JSON_EXCLUDED_KEYS=exception`. La dirección va dentro de la excepción cuando el servidor SMTP la repite al rechazarla. Se conserva el aviso de que el envío ha fallado y se pierden las trazas de **todas** las excepciones. Como es una propiedad de Quarkus y no una opción de Keycloak, la prueba de fuga se repite al actualizar Keycloak.
- **D-22 Riesgos residuales asumidos, sin relé local por ahora:**
  - un enlace anterior sin usar sigue valiendo hasta caducar, aunque se cambie la contraseña con otro, y pide segundo factor;
  - si el correo de la cuenta cambia con el enlace ya abierto, ese enlace sigue sirviendo, y pide segundo factor;
  - quien controle el buzón puede bloquear la cuenta 15 minutos con cinco códigos erróneos;
  - con el servidor SMTP colgado, la respuesta tarda unos 10 s solo si la cuenta existe.

### Tras el incremento 1 (26-12-2026)

Con el incremento 1 implementado y aprobado por el `supervisor`, se le preguntó:

> «¿Aceptas las tres recomendaciones: asumir los dos riesgos y bajar el plazo de entrada a 10 minutos, dejar la renovación simultánea para una tarea aparte y conservar las sesiones de Keycloak posteriores al cambio?»

Respondió:

> «acepto las tres recomendaciones, actualiza el plan y cierra T-05»

Con esa respuesta quedan aceptadas:

- **D-23 Dos riesgos asumidos en el cierre de sesiones, y plazo de entrada de 10 minutos.** Los dos exigen la contraseña antigua **y** el segundo factor:
  - **Entrada a medias.** Keycloak fija `auth_time` al terminar la entrada. Si se empieza con la contraseña antigua y se termina después del cambio, se admite, y ninguna pasada posterior la cierra. La ventana es de 30 minutos desde el inicio (`accessCodeLifespanLogin`, 1800 s por defecto). La sesión que se abre dura 30 días y se renueva.
  - **URL manipulada en `update_password`.** Quien ya tiene una sesión abierta puede cancelar el cambio y sustituir `cancelled` por `success` en la URL de vuelta. Si lo hace hasta 2 s después de un restablecimiento ajeno, conserva su sesión. No depende del azar: sondeando la contraseña antigua se acertó 3 de 3 veces en las pruebas, sin pasar por el límite del gateway.
  - **Mitigación:** el comando de T-07 baja `accessCodeLifespanLogin` a 600 s. Solo acorta la entrada a medias. Se le explicó que:
    - toda la entrada, incluida el alta del segundo factor, tendrá que caber en 10 minutos;
    - si se sospecha que alguien tiene también el segundo factor, hay que restablecerlo además de la contraseña.
- **D-24 La renovación simultánea va en una tarea aparte, fuera de este plan.** Un refresh que rota mientras se revocan todos sobrevive (`api/src/SomosCotorra.Api/Auth/TokenService.cs:90` y `:218`). Es anterior a este plan y afecta también a «cerrar todas las sesiones», a la MFA y al cambio de contraseña.
- **D-25 Se conservan las sesiones de Keycloak iniciadas desde el segundo del cambio**, para no cerrar la recién abierta. Las de la app se revocan todas.

### Durante el incremento 2 (27-12-2026)

La activación se hizo primero como un script de Bash con `kcadm.sh`, y sus pruebas alargaban mucho la suite. Mensajes del usuario, en orden:

> «antes de lanzar las revisiones, prefiero que optimices las pruebas, demoran demasiado, encuentra alguna forma»

> «es posible pasar ese script a rust?»

Se le desaconsejó Rust y se le propuso seguir con Bash si las pruebas quedaban en un tiempo razonable y pasar a C# si no. Respondió:

> «si ves que las pruebas no tienen tiempo razonable, ve con lo propuesto»

Se le concretó el criterio: C# si la suite supera 3 min 33 s (213 s, lo que tarda `HEAD` sin carga) y el script es la causa. También se le dijo que se le consultaría si el cambio obligara a rebajar la seguridad o a cambiar de fondo cómo se activa en producción.

- **D-27 La activación es un comando en C# de la API contra la Admin API REST de Keycloak, no un script de Bash.** El criterio se cumple:
  - la suite tardó 428, 522 y 584 s, medidos con el equipo en uso;
  - solo los 358 arranques de `kcadm.sh` suman 280 s, más que los 213 s de toda la suite de `HEAD`;
  - quitar las tandas de pruebas ahorraba unos 2 minutos estimados, pero aparecieron fallos por tiempo agotado en Keycloak: se restauran.

Después se le propusieron dos recomendaciones y respondió:

> «acepto las dos recomendaciones»

- **D-28 `--check` falla si `accessCodeLifespanUserAction` supera a `accessCodeLifespanLogin`**, porque un enlace todavía vigente daría un error 400. Que `--apply` solo avise, sin cambiar ese valor, es un detalle del plan que no se le preguntó.
- **D-32 Los fallos de conexión a PostgreSQL (`NpgsqlException`) van en una tarea aparte, fuera de este plan**, porque ya ocurrían antes del incremento 2. A cambio, T-09 exige tres pasadas completas de la suite de la API, sin ningún fallo en las pruebas de T-06 a T-08 y sin más fallos de conexión que en la versión anterior.

Al medirlo, esa última condición **no se cumplió**: hubo 9 fallos de conexión en las tres pasadas del incremento y 4 en las tres de la versión anterior, ninguno en pruebas de T-06 a T-08 (detalle en T-09 de [tasks.md](tasks.md)). Con esos datos se le preguntó:

> «¿Aceptas cerrar el incremento 2 con 9 fallos de conexión frente a 4 y dejar la causa para la tarea aparte?»

Respondió:

> «acepto, cierra T-09 y dame los comandos de commit»

- **D-33 El incremento 2 se cierra sin cumplir la condición de D-32 sobre los fallos de conexión.** El usuario lo aceptó sabiéndolo. No se ha demostrado que las pruebas nuevas no influyan: la causa se busca en la tarea aparte.

Las decisiones de diseño del comando (D-29 a D-31) se le describieron en un resumen y no ha objetado, pero **no** se le preguntaron: siguen en «Decisiones por defecto».

### Tras el incremento 3 (27-12-2026)

Con el incremento 3 aprobado por el `supervisor`, se le hicieron dos recomendaciones y respondió:

> «acepto las dos recomendaciones, aplícalas y cierra T-11»

- **D-34 El aviso de correo enviado va en un recuadro**, como el de los errores pero sin rojo, y solo en las páginas de acceso. Se aplica a los mensajes `success` del tema; las confirmaciones de la app no cambian.
- **D-35 Los textos del enlace caducado y del usado dicen cómo pedir otro:** «Para pedir otro, entra en Cotorra y pulsa «¿La olvidaste?».». «Volver a Cotorra» lleva a `/login`, que en `oidc` solo tiene el botón «Entrar».

También se le contó, sin que objetara, que **«Contraseña cambiada» solo sale al terminar una recuperación** y no al acabar otras acciones que envíe un administrador, que siguen diciendo «Cuenta actualizada». Queda un límite conocido, que se deja como está: también saldría si alguien llamara a mano a la Admin API (`send-verify-email` o `execute-actions-email`) con `client_id=cotorra-api`. Ni la consola ni el repositorio lo hacen.

### Al cerrar el incremento 4 (27-12-2026)

T-12 exigía la suite e2e completa en verde. En la pasada del implementador falló una prueba de voz ajena a la recuperación, así que se le preguntó:

> «¿Aceptas cerrar T-12 y el incremento 4, dejando la prueba intermitente de voz («el indicador de quién habla») para una tarea aparte?»

Respondió:

> «acepto, cierra T-12 y dame los comandos de commit»

- **D-36 La prueba intermitente de voz va en una tarea aparte y no impide cerrar T-12 ni el incremento 4.** No la causa este plan: falla igual con el cliente web de `da6bdf3`. No se conoce la causa ni si afecta a usuarios reales (detalle en T-12 de [tasks.md](tasks.md)).

### Proveedor de correo (27-12-2026)

Tras una comparación de proveedores que recomendaba Resend y daba Mailgun como alternativa, por guardar menos tiempo los datos y permitir la región UE, el usuario respondió:

> «elijo mailgun»

> «anota la elección de mailgun en el plan 015»

- **D-37 El proveedor de correo es Mailgun.** Solo ha decidido el proveedor. La región, el puerto y el resto de la configuración son recomendaciones sin confirmar, y nada se ha probado (detalle en T-15 de [tasks.md](tasks.md)).

**Sin decidir:** el dominio o subdominio y la dirección del remitente. Tampoco se sabe si el dominio ya tiene buzones. Solo bloquea la activación (T-15 y T-16 de [tasks.md](tasks.md)).

## Decisiones por defecto

Propuestas por el plan que **no** se le plantearon expresamente al usuario. Se cambian si no encajan. Conservan la numeración original.

- **D-04 La recuperación nunca borra ni cambia segundos factores.** Quien pierde la contraseña y también el dispositivo usa un código de recuperación o pide `idp-admin mfa-reset` (`infra/PRODUCCION.md:650-662`).
- **D-06 Tras restablecer hay que volver a entrar** con la contraseña nueva y el segundo factor. No se abre sesión desde el enlace: el paso de envío lleva `force-login=true` (Q3). La API ya rechaza cualquier entrada sin `acr` de nivel 2 (`OidcCallback.cs:85-91`). Coste: Keycloak rechaza un código TOTP repetido, así que quizá haya que esperar al siguiente (hasta 30 s).
- **D-10 Misma respuesta exista o no la cuenta:** «Si hay una cuenta con ese correo, recibirás un enlace». El enlace, además, es de un solo uso.
- **D-11 SMTP solo por entorno** (`SMTP_*` en `infra/.env`). La contraseña se lee del almacén (*vault*) de Keycloak, para que no acabe en su base ni en las copias, que no van cifradas. La prueba de concepto lo confirmó (Q8). Coste: cambiarla obliga a recrear Keycloak con `--force-recreate`.
- **D-12 El comando es idempotente y la única definición del flujo**, `idp-admin recovery` (D-27), tanto en local como en producción. Cambiar el JSON no cambia un realm ya importado (`infra/PRODUCCION.md:444-445`).
- **D-15 Solo modo `oidc`.** En `local` y `dual` no aparece y no se crea ninguna alternativa.
- **D-18 El correo no lleva el nombre visible, la dirección ni imágenes.** El nombre lo elige el usuario y podría usarse para colar texto engañoso. Cambiada en parte el 27-12-2026: el correo HTML lleva una imagen, el logo ([ficha 018](../018-correo-de-recuperacion-con-logo/odd.md)).
- **D-19 Los correos nuevos tampoco se verifican**, ni en el registro ni al cambiar el correo de la cuenta. Vale el mismo razonamiento de D-05. Consecuencia: quien escriba mal su correo no podrá recuperarse solo.
- **D-20 Sin avisos por correo** del tipo «tu contraseña ha cambiado».
- **D-26 `--off` no devuelve el plazo de entrada a 30 minutos.** Solo apaga la recuperación: los 600 s protegen la entrada normal, que sigue en uso.
- **D-29 El comando se ejecuta en un servicio de compose aparte, `keycloak-recovery`**, con la imagen de la API, un perfil propio y solo las variables que necesita. La API en servicio no recibe la credencial del administrador, y este contenedor no recibe los secretos de la API. Comparte la red de Keycloak (`network_mode: service:keycloak`), así que la credencial no sale de `localhost`, como con el script.
- **D-30 El comando no ve la contraseña SMTP: recibe un indicador leído del contenedor de Keycloak en marcha.** Sin él, con `SMTP_USER`, falla sin tocar el realm. Comprueba lo mismo que el script: que hay contraseña, no que sea la correcta.
- **D-31 La acción es siempre explícita:** `--apply`, `--check` u `--off`. Sin ninguna, el comando no hace nada y muestra el uso.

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
- Corregir la renovación simultánea del refresh durante una revocación (D-24): tarea aparte.
- Buscar la causa de los fallos intermitentes `NpgsqlException` de la suite de la API (D-32 y D-33): tarea aparte.
- Buscar la causa de la prueba intermitente de voz «el indicador de quién habla» (D-36): tarea aparte.
- Dar más permisos a la cuenta de servicio `cotorra-admin` de la API: el comando usa un administrador temporal.
- Servidor de correo propio en el VPS, tampoco un relé local (D-22).
- Dar el diseño de la app a la respuesta 429 del gateway: hoy es un JSON, también en el límite de formularios.
- Cambios en `desktop/`.

## Referencias

- Prueba de concepto de este plan: [poc.md](poc.md).
- Integración de Keycloak: `.claude/plans/008-integracion-keycloak/` (sus decisiones D-03, D-09, D-11, D-19, D-20, D-24, D-37, D-39 y la decisión 20; su `poc.md`, P4, P9, P11 y P12).
- Plan 007, política e indicador de fortaleza: `.claude/plans/007-requisitos-de-contrasena/`.
- Gateway: `.claude/plans/005-api-gateway/`.
- Producción: `infra/PRODUCCION.md`. Local: `infra/DESARROLLO-LOCAL.md`. Contrato: `docs/referencia.md`.
- Convenciones y política de PII: `AGENTS.md`. Pruebas de la API: `.claude/skills/pruebas-api/SKILL.md`.
