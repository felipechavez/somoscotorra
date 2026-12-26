# Recuperación de contraseña por correo: tareas

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [plan.md](plan.md) · [poc.md](poc.md)

Estado: plan aprobado por el usuario el 25-12-2026, en curso (5 de 16): incrementos 0 (T-01 y T-02) y 1 (T-03 a T-05) hechos el 26-12-2026, con el plan ajustado a sus resultados y a lo que aceptó el usuario. Rama `feature/recuperacion-por-correo`, desde `da6bdf3`. Lo siguiente es el incremento 2. Sigue pendiente elegir proveedor, dominio y remitente del correo (solo bloquea T-15 y T-16). Una casilla se marca solo cuando su «Hecho cuando» está comprobado. Los commits los ejecuta el usuario, en Conventional Commits y sin atribución a IA.

<!-- tablero: en-curso -->

## 0. Prueba de concepto y puerta

- [x] **T-01** Prueba de concepto contra Keycloak 26.8.2 (Q1 a Q10).
  - Requisitos: RF-01, RF-03, RF-04, RNF-01, RNF-03.
  - Archivos: `.claude/plans/015-recuperacion-de-contrasena-por-correo/poc.md`; lo demás, desechable y fuera del repositorio.
  - Dependencias: ninguna (el uso de Mailpit está aceptado, D-17).
  - Pruebas unitarias: No aplica: es una comprobación manual con scripts desechables.
  - Pruebas e2e: No aplica todavía; los pasos se reutilizan en T-12.
  - Hecho cuando: cada pregunta tiene resultado y evidencia sin datos reales, y quedan anotados los identificadores de los pasos del flujo, las categorías de log y la versión y el digest de Mailpit.
- [x] **T-02** Puerta: revisión del `supervisor` y visto bueno del usuario a los resultados.
  - Requisitos: RF-01.
  - Archivos: `intent.md`, `specs.md`, `plan.md` y `tasks.md` de esta carpeta.
  - Dependencias: T-01.
  - Pruebas unitarias: No aplica: es una revisión.
  - Pruebas e2e: No aplica: es una revisión.
  - Hecho cuando: el `supervisor` aprueba `poc.md`, el usuario da su visto bueno a los resultados (y decide si falla Q1, Q2 o Q3) y el plan queda ajustado.
  - Resultado (26-12-2026): Q1, Q2 y Q3 pasan. El `supervisor` aprobó `poc.md` en la segunda vuelta. El usuario respondió «acepto las tres recomendaciones, actualiza el plan y cierra T-02» ([intent.md](intent.md), D-09, D-21 y D-22).

## 1. La API cierra sesiones al cambiar la contraseña

- [x] **T-03** Fecha del último cambio de contraseña y reconciliación.
  - Requisitos: RF-06, RNF-03, RNF-05, RNF-07.
  - Archivos: `api/src/SomosCotorra.Api/Auth/User.cs`, `Data/Migrations/` (nueva), `Auth/Idp/` (clase nueva), `Auth/Idp/IdpReconciliationService.cs`; `api/tests/SomosCotorra.Api.Tests/IdpReconciliationTests.cs`, `KeycloakRealTests.cs`.
  - Dependencias: ninguna.
  - Pruebas unitarias:
    - éxito: fecha posterior, con sello rotado, refresh revocados, SignalR desconectado y fecha guardada;
    - reglas: solo en `oidc`; cuentas borradas o deshabilitadas no se consultan;
    - límites: primera pasada sin fecha, segunda pasada sin cambios, fecha más antigua (copia restaurada), usuario sin credencial de contraseña;
    - errores: Keycloak falla para un usuario y se revisa al resto; fallo al rotar el sello y reintento;
    - negativos: un JWT y un refresh anteriores dan 401; pasada abortada, sin cierres; logs sin correos;
    - interacciones: llamadas a `FakeIdpAdmin` y, con Keycloak real, un cambio hecho por la Admin API.
  - Pruebas e2e: se cubre en T-12 (escenario 1).
  - Hecho cuando: se cumplen los criterios de reconciliación de RF-06 y la suite de la API está en verde.
  - Resultado (26-12-2026): suite de `api/SomosCotorra.slnx` en verde (1192 pruebas, 0 errores, 0 omitidas). La comparación y el cierre están en `Auth/Idp/IdpPasswordChanges.cs`, registrada en `Program.cs`. El cambio se reclama con un UPDATE condicional dentro de la transacción que rota el sello. En Keycloak no se cierran las sesiones iniciadas a partir del cambio, para no cerrar la recién abierta.
- [x] **T-04** Comprobación en el callback de entrada y en el cambio desde la app.
  - Requisitos: RF-05, RF-06, RNF-05.
  - Archivos: `api/src/SomosCotorra.Api/Auth/Oidc/OidcCallback.cs`; `OidcTests.cs`, `OidcAccountTests.cs`.
  - Dependencias: T-03.
  - Pruebas unitarias:
    - éxito: entrada posterior al cambio, que cierra lo antiguo y abre una sesión que sobrevive a la siguiente pasada;
    - reglas: `update_password` conserva la sesión actual tras la siguiente pasada;
    - límites: `auth_time` en el mismo segundo que el cambio; usuario sin fecha guardada;
    - errores: Keycloak no responde al leer la credencial y la entrada sigue;
    - negativos: SSO con `auth_time` anterior o ausente no abre sesión; sin `acr` de nivel 2 sigue rechazándose;
    - interacciones: se cierra en Keycloak la sesión rechazada y se conserva la actual en el caso válido.
  - Pruebas e2e: se cubre en T-12 (escenario 1).
  - Hecho cuando: se cumplen los criterios de callback de RF-06 y las pruebas OIDC existentes siguen en verde.
  - Resultado (26-12-2026): en verde, sin cambiar pruebas existentes. Si no se puede leer la credencial pero ya hay una fecha guardada posterior a `auth_time`, se rechaza. Con Keycloak 26.8.2, `auth_time` se fija al terminar el flujo (contraseña temporal, `UPDATE_PASSWORD` obligatoria y `kc_action`), así que la regla no rechaza esas entradas (`KeycloakRealTests`).
  - Corrección tras la revisión (26-12-2026): como `kc_action_status` se puede falsear, en `update_password` la fecha solo se guarda si `auth_time - createdDate` está entre 0 y 2 s (medido en cambios propios: 0 o 1 s; otra acción pendiente se ejecuta antes). Si no, la siguiente pasada cierra también la sesión actual. Residuo: quien cancele y falsee el estado en esos segundos tras un restablecimiento ajeno (asumido, D-23).
- [x] **T-05** Revisión del `supervisor` del incremento 1.
  - Requisitos: RF-06.
  - Archivos: ninguno.
  - Dependencias: T-03, T-04.
  - Pruebas unitarias: No aplica: es una revisión.
  - Pruebas e2e: No aplica: es una revisión.
  - Hecho cuando: el `supervisor` aprueba el incremento.
  - Resultado (26-12-2026): aprobado en la segunda vuelta, con 1203 de 1203 pruebas en verde. El usuario respondió «acepto las tres recomendaciones, actualiza el plan y cierra T-05» ([intent.md](intent.md), D-23 a D-25). Sin comprobar en un navegador real ni con un cambio propio que use passkey: queda en T-12.

## 2. SMTP, realm, entorno local y gateway

- [ ] **T-06** Variables SMTP, contraseña fuera del realm, Mailpit en local y logs sin correos ni enlaces.
  - Requisitos: RF-08, RF-09, RF-11, RNF-03, RNF-04.
  - Archivos: `infra/docker-compose.yml`, `infra/docker-compose.prod.yml`, `infra/.env.example`, `infra/env.prod.example`, `infra/keycloak.Dockerfile` (`--vault=file`), `infra/Caddyfile` (filtro de `key`).
  - Dependencias: T-02.
  - Qué incluye: `configs.content` con `${SMTP_PASSWORD:-}`, `KC_VAULT_DIR` y `QUARKUS_LOG_CONSOLE_JSON_EXCLUDED_KEYS=exception` en `keycloak`, en los dos compose; Mailpit con la versión y el digest de [plan.md](plan.md); y el bloque `log default` en Caddy.
  - Pruebas unitarias: No aplica: es configuración. Se comprueba a mano:
    - `docker compose config` y un arranque real, con y sin `SMTP_*`, en los dos compose;
    - `caddy validate` y, con el gateway parado, un enlace abierto: ni la URL ni `Referer` llevan el valor de `key`;
    - un SMTP que rechaza al destinatario repitiendo su dirección: el log de Keycloak conserva el código del fallo y no contiene la dirección;
    - el escáner de fugas.
  - Pruebas e2e: se cubre en T-12.
  - Hecho cuando:
    - sin `SMTP_*` todo arranca como antes;
    - Mailpit solo está en desarrollo y en `127.0.0.1`;
    - con un SMTP autenticado, el correo llega y `SMTP_PASSWORD` no aparece en `keycloak.dump`, en los logs ni en `docker inspect` (el realm se configura a mano para esta prueba, antes de T-07);
    - al cambiar la contraseña, `up -d --force-recreate keycloak` aplica la nueva;
    - las comprobaciones de logs de arriba pasan.
- [ ] **T-07** Script `apply-recovery.sh` y su uso en local.
  - Requisitos: RF-03, RF-04, RF-05, RF-06, RF-08, RF-09, RF-11, RNF-04.
  - Archivos: `infra/keycloak/apply-recovery.sh` (nuevo), `infra/keycloak.Dockerfile` y su `.dockerignore`, `infra/levantar-local.ps1`; `KeycloakRealTests.cs`, `Support/SharedKeycloak.cs`.
  - Dependencias: T-06.
  - Primer paso: comprobar que `kcadm.sh` crea el flujo con la estructura y la configuración de la tabla de [plan.md](plan.md). La prueba de concepto lo hizo con la Admin API REST. Si no puede, se para y se consulta.
  - Pruebas unitarias: en `KeycloakRealTests`, con el script ejecutado en el contenedor:
    - aplica todo en un realm recién importado; repetirlo no duplica nada;
    - el flujo leído después coincide con la tabla de [plan.md](plan.md), sin `reset-otp`;
    - `--check` antes y después; `--off`;
    - `--check` sale con 1 si `force-login` no es `true` o si el realm referencia `${vault.smtp-password}` y no hay contraseña;
    - una variable vacía o `SMTP_SECURITY=none` fuera de local falla sin tocar el realm;
    - `SMTP_USER` sin contraseña falla sin tocar el realm; sin ninguno de los dos no queda la referencia al almacén;
    - la duración del enlace de recuperación es de 900 s y el valor general no cambia;
    - `accessCodeLifespanLogin` queda en 600 (D-23); `--check` sale con 1 si tiene otro valor, y `--off` no lo cambia (D-26);
    - los usuarios y sus credenciales no cambian;
    - la salida no contiene secretos.
  - Comprobación manual, con plazos cortos para no esperar: un enlace todavía vigente, abierto en el mismo navegador cuando el plazo de entrada ya ha vencido, permite completar la recuperación. Si no, se para y se consulta, porque 600 s no sería compatible con un enlace de 15 minutos.
  - Pruebas e2e: se cubre en T-12.
  - Hecho cuando: se cumplen los criterios de RF-08, la comprobación manual está anotada, `levantar-local.ps1` se ejecuta dos veces seguidas sin errores y el script funciona también con el administrador temporal de un contenedor aparte ([poc.md](poc.md), Q9), como se usará en producción.
- [ ] **T-08** Límite de la recuperación en el gateway.
  - Requisitos: RNF-02, RNF-03, RNF-05.
  - Archivos: `api/src/SomosCotorra.Gateway/appsettings.json`, `GatewayOptions.cs`, `Program.cs`; `api/tests/SomosCotorra.Gateway.Tests/RateLimitingTests.cs`, `RoutingTests.cs`, `LogPrivacyTests.cs`, `ConfigurationTests.cs`.
  - Dependencias: T-02 (rutas de Q10).
  - Pruebas unitarias:
    - éxito: 10 peticiones, mezclando `GET` y `POST`, pasan y llegan a Keycloak;
    - reglas: opciones no válidas impiden arrancar;
    - límites: la petición 11 da 429 sea cual sea el método; otra IP no se ve afectada; tras un `POST`, los `GET` repetidos se cortan al agotar el cupo;
    - errores: Keycloak caído da 502 sin query en los logs;
    - negativos: `/` final, `reset%2Dcredentials` y `login%2Dactions` comparten el cupo; las mayúsculas no dan otro aparte; los `POST` con `;x=1` o `//` siguen bajo el límite de formularios; el límite de entrada no se gasta con la recuperación, ni al revés;
    - interacciones: el valor de `key` no aparece en ningún log.
  - Pruebas e2e: No aplica: las e2e corren con el límite desactivado.
  - Hecho cuando: se cumplen los criterios de RNF-02 que dependen del gateway, sus pruebas están en verde y, contra un Keycloak real con el límite activo, una recuperación con TOTP se completa y 1 `POST` más 40 `GET` no envían más de 10 correos. El 429 sale como JSON, sin el diseño de la app: es lo previsto.
- [ ] **T-09** Revisión del `supervisor` del incremento 2.
  - Requisitos: RF-08, RNF-02, RNF-03, RNF-04.
  - Archivos: ninguno.
  - Dependencias: T-06, T-07, T-08.
  - Pruebas unitarias: No aplica: es una revisión.
  - Pruebas e2e: No aplica: es una revisión.
  - Hecho cuando: el `supervisor` aprueba el incremento, con atención a secretos y logs.

## 3. Páginas y correo

- [ ] **T-10** Páginas del tema.
  - Requisitos: RF-02, RF-03, RF-04, RF-05, RF-10, RNF-01, RNF-06.
  - Archivos: en `web/idp-theme/src/login/`: `KcPage.tsx`, `Template.tsx`, `i18n.ts`, `pages/Login.tsx`, `pages/Info.tsx`, `pages/Error.tsx`, `pages/LoginResetPassword.tsx` (nuevo), `pages/access.test.tsx`.
  - Dependencias: T-02.
  - Pruebas unitarias (Vitest):
    - «¿La olvidaste?» con la función activa, ausente con ella apagada y al reautenticar;
    - la página envía `username` a la acción de Keycloak, muestra el error en su campo y permite volver;
    - el aviso de correo enviado se anuncia con `role="status"` y no confirma que la cuenta exista;
    - las páginas de información y de error sin URL enlazan a `/login`, y con URL siguen igual;
    - al terminar se lee «Contraseña cambiada», y el enlace caducado y el usado tienen texto propio que invita a pedir otro;
    - un solo `h1`, sin estilos en línea y todos los controles alcanzables con el teclado.
  - Pruebas e2e: se cubre en T-12.
  - Hecho cuando: las pruebas pasan, las de la app que comprueban la ausencia de «¿La olvidaste?» no han cambiado, y la imagen de Keycloak se construye.
- [ ] **T-11** Plantilla del correo y revisión del `supervisor` del incremento 3.
  - Requisitos: RF-07, RNF-03.
  - Archivos: `web/idp-theme/src/email/` (nuevo), `web/idp-theme/src/emailTheme.test.ts` (nuevo).
  - Dependencias: T-07, T-10.
  - Pruebas unitarias (Vitest, sobre los archivos): existen la versión HTML y la de texto; ninguna tiene URL externas, imágenes ni datos del usuario; todas las claves de texto existen en español.
  - Pruebas e2e: el contenido real se comprueba en T-12.
  - Hecho cuando: Mailpit muestra el correo con las dos versiones, el asunto correcto y la duración de 15 minutos, y el `supervisor` aprueba el incremento.

## 4. E2e, documentación y revisión final

- [ ] **T-12** E2e de la recuperación.
  - Requisitos: RF-02 a RF-07, RF-10, RNF-01, RNF-05.
  - Archivos: `web/e2e/recuperacion.spec.ts` (nuevo), `web/e2e/keycloak.ts`.
  - Dependencias: T-05, T-09, T-11.
  - Pruebas unitarias: No aplica: la tarea son pruebas e2e.
  - Pruebas e2e: los siete escenarios de «Verificación» de [plan.md](plan.md). Se saltan fuera de `oidc`, como `keycloak.spec.ts`.
  - Comprobación manual en local, sin prueba automática:
    - cancelar la passkey (autenticador virtual) no cambia la contraseña;
    - un enlace abierto pasados 15 minutos reales se rechaza;
    - en un navegador real, «Cambiar contraseña» desde la app conserva la sesión actual tras la siguiente pasada de reconciliación, con TOTP y con passkey (autenticador virtual) como segundo factor. El incremento 1 no lo comprobó.
  - Hecho cuando: pasan los siete, la suite e2e completa sigue en verde en `oidc`, la comprobación manual está anotada y, tras ejecutarlo todo, los logs no contienen correos ni enlaces.
- [ ] **T-13** Documentación.
  - Requisitos: RF-06, RF-11, RNF-02, RNF-03, RNF-04, RNF-06, RNF-07.
  - Archivos: `infra/PRODUCCION.md`, `infra/DESARROLLO-LOCAL.md`, `docs/referencia.md`, `README.md`, `AGENTS.md`; comentarios «no hay SMTP» de `KeycloakAdminClient.cs:63` e `IIdpAdminClient.cs:42`.
  - Dependencias: T-12.
  - Pruebas unitarias: No aplica: son textos; se ejecuta el escáner de fugas.
  - Pruebas e2e: No aplica: son textos.
  - Hecho cuando:
    - la guía cubre proveedor, DNS, activación, comprobaciones, `--off`, ayuda a quien no tiene segundo factor y efecto en la vuelta atrás;
    - la guía dice que cambiar la contraseña SMTP exige `up -d --force-recreate keycloak` y un correo de prueba, porque un despliegue no la aplica;
    - la guía da el comando del administrador temporal en un contenedor aparte, ensayado tal como quedará escrito (en la prueba de concepto, la variable del secreto se declaró en un archivo de override), cómo borrarlo, y advierte de que **nunca** se ejecute `bootstrap-admin` dentro del contenedor en marcha;
    - la guía explica el límite (2 o 3 recuperaciones cada 15 minutos por IP), el tope diario del proveedor, los riesgos asumidos (D-22 y D-23) y cómo buscar un fallo de envío en el log, que ya no lleva trazas;
    - la guía pide repetir la prueba de fuga en los logs al actualizar Keycloak;
    - la guía explica el cierre de sesiones de RF-06, que puede desplegarse antes que el resto:
      - entrar una vez justo después de desplegar: sin `auth_time` se rechazarían todas las entradas;
      - la detección empieza en la primera pasada completa, 5 minutos después de cada arranque, o más si Keycloak falla;
      - un restablecimiento hecho antes de desplegar no se detecta nunca; si hubo alguno sospechoso, `idp-admin revoke-all-sessions --yes`, que cierra las sesiones de todos;
      - restaurar una copia de Keycloak devuelve la contraseña anterior sin cerrar sesiones;
      - `idp-migrate --sync` cambia la fecha de las contraseñas: tras una vuelta a `local`, la primera comparación al regresar a `oidc` cerraría sesiones;
      - si se sospecha que alguien tiene también el segundo factor, se restablece además de la contraseña (`idp-admin mfa-reset`);
    - la guía dice que, tras ejecutar el script, la entrada completa tiene que caber en 10 minutos, y que `--off` no lo cambia;
    - la frase «No hay recuperación por correo» queda corregida;
    - cada comando de la guía se ha ensayado en local o se marca como no ensayado;
    - en una pila de producción local, con Caddy, el recorrido no da violaciones de CSP y, con el gateway parado y después con Keycloak parado, el log de Caddy no contiene el valor de `key`.
- [ ] **T-14** Revisión final del `supervisor`.
  - Requisitos: todos.
  - Archivos: ninguno.
  - Dependencias: T-12, T-13.
  - Pruebas unitarias: No aplica: es una revisión.
  - Pruebas e2e: No aplica: es una revisión.
  - Hecho cuando: el `supervisor` aprueba el conjunto.

## 5. Activación en producción (la hace el usuario)

- [ ] **T-15** Proveedor de correo, DNS y versión de Compose del VPS.
  - Requisitos: RF-08, RF-11, RNF-02, RNF-03.
  - Archivos: ninguno en el repositorio (`infra/.env` del VPS).
  - Dependencias: que el usuario elija proveedor, dominio y remitente. Conviene empezar pronto por los plazos del DNS. La comprobación de Compose no espera a esa elección: va **antes de desplegar cualquier versión que incluya T-06**.
  - Pruebas unitarias: No aplica: es una gestión externa.
  - Pruebas e2e: No aplica: es una gestión externa.
  - Hecho cuando: el dominio está verificado con SPF, DKIM y DMARC, el seguimiento está desactivado, hay un tope diario, el VPS alcanza el servidor SMTP y su versión de Compose está anotada y admite `configs.content`.
- [ ] **T-16** Despliegue, activación y comprobación real.
  - Requisitos: RF-08, RF-10, RF-11, RNF-03, RNF-04, RNF-07.
  - Archivos: el resultado se anota en este `tasks.md`.
  - Pasos: los del incremento 5 de [plan.md](plan.md): Keycloak se recrea con `--force-recreate`, y el administrador temporal se crea en un contenedor aparte, tras comprobar la memoria libre del VPS.
  - Dependencias: T-14, T-15 y el fin de la ventana de reversión (28-12-2026, D-14).
  - Pruebas unitarias: No aplica: es una operación en producción.
  - Pruebas e2e: No aplica en producción; el recorrido se hace a mano, también desde la app de escritorio. Se anota qué se probó de Firefox, Safari y una passkey en un dispositivo real, que nadie ha comprobado aún.
  - Hecho cuando: el usuario recupera su propia contraseña con un correo real enviado por TLS, SPF, DKIM y DMARC pasan, los logs no contienen correos ni enlaces, el permiso temporal de administrador está borrado y los usuarios están avisados.

## Trazabilidad requisito a tareas

T-14 revisa todos los requisitos y no se repite en la tabla.

| Requisito | Tareas |
|---|---|
| RF-01 Prueba de concepto y puerta | T-01, T-02 |
| RF-02 Pedir el enlace | T-10, T-12 |
| RF-03 Enlace de un solo uso y con caducidad | T-01, T-07, T-10, T-12 |
| RF-04 Segundo factor obligatorio | T-01, T-07, T-10, T-12 |
| RF-05 Contraseña nueva y nueva entrada | T-04, T-07, T-10, T-12 |
| RF-06 Cierre de las sesiones de la app | T-03, T-04, T-05, T-07, T-12, T-13 |
| RF-07 Correo de recuperación | T-11, T-12 |
| RF-08 SMTP y realm ya importado | T-06, T-07, T-09, T-15, T-16 |
| RF-09 Entorno local | T-06, T-07 |
| RF-10 Otro dispositivo y escritorio | T-10, T-12, T-16 |
| RF-11 Activación y apagado | T-06, T-07, T-13, T-15, T-16 |
| RNF-01 Sin enumeración | T-01, T-10, T-12 |
| RNF-02 Límites y abuso | T-08, T-09, T-13, T-15 |
| RNF-03 Privacidad y logs | T-01, T-03, T-06, T-08, T-09, T-11, T-13, T-15, T-16 |
| RNF-04 Secretos | T-06, T-07, T-09, T-13, T-16 |
| RNF-05 Pruebas | T-03, T-04, T-08, T-12 |
| RNF-06 Accesibilidad y CSP | T-10, T-13 |
| RNF-07 Despliegue y documentación | T-03, T-13, T-16 |
