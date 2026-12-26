# Recuperación de contraseña por correo: diseño técnico

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [tasks.md](tasks.md)

## Hechos del código que condicionan el diseño

**Realm e infraestructura**

- El realm admite el correo como usuario, no lo verifica y tiene la recuperación apagada (`infra/keycloak/realm-cotorra.json:12-16`). No define `resetCredentialsFlow` ni `smtpServer`, así que usaría el flujo de recuperación de fábrica de Keycloak.
- El segundo factor ya está descrito en el subflujo `cotorra second factor` (`realm-cotorra.json:237-272`). La condición «no tiene ninguno» existe como `conditional-credential` con la configuración `cotorra second factor missing` (`:280-285` y `:388-394`), y `deny-access-authenticator` ya se usa en otro flujo (`:371`).
- El realm se importa una sola vez; cambiar el JSON no cambia uno ya importado (`infra/PRODUCCION.md:444-445`; `poc.md` del plan 008, P11). El plan 008 aplicó esos cambios a mano por la consola (`infra/PRODUCCION.md:507-512`) o con `kcadm.sh` dentro del contenedor (`:485-489`, `infra/levantar-local.ps1:169`).
- La cuenta de servicio de la API no puede modificar el realm: 403 a propósito (`infra/PRODUCCION.md:512`).
- En producción el administrador temporal está borrado y el actual tiene MFA (`.claude/plans/008-integracion-keycloak/tasks.md:10`). El script no puede contar con `KC_BOOTSTRAP_ADMIN_*`.
- La copia de seguridad incluye `keycloak.dump`, con la configuración del realm, y la guía recomienda cifrarla solo si el destino no es de confianza (`infra/PRODUCCION.md:714-763`).

**API**

- El callback abre sesión solo con `acr` de nivel 2 (`api/src/SomosCotorra.Api/Auth/Oidc/OidcCallback.cs:81-87` y `:234-236`). En una entrada normal no compara `auth_time` (`:162-165`), aunque sí en la reautenticación (`:143-154`).
- El cambio de contraseña desde la app rota el sello, revoca las demás familias, desconecta SignalR y cierra las demás sesiones de Keycloak (`OidcCallback.cs:174-202`). Un cambio hecho fuera de ese camino no lo detecta nadie.
- La reconciliación corre cada 5 minutos en `dual` y `oidc` (`Auth/Idp/IdpReconciliationService.cs:38-53`, `Common/Options.cs:59`) y `DisableAsync` ya tiene el patrón de cierre (`IdpReconciliationService.cs:167-187`).
- `ListCredentialsAsync` ya devuelve la fecha de cada credencial sin leer el secreto (`Auth/Idp/KeycloakAdminClient.cs:207-223`). Que `createdDate` cambia al cambiar la contraseña lo cubre `KeycloakRealTests.cs:199`; que no cambia con el rehash a Argon2 lo comprobó la prueba de concepto del plan 008 (P4).
- El JWT caduca a los 15 minutos (`Common/Options.cs:11`), pero lleva la huella del sello y se comprueba en cada petición (`Auth/SessionValidator.cs:16-32`): al rotarlo deja de valer en el acto.
- `DisconnectUserAsync` solo cierra conexiones de SignalR, no participantes de LiveKit (`Realtime/RealtimeNotifier.cs:197-208`).
- El cambio de correo actualiza primero Keycloak y no envía `emailVerified` (`KeycloakAdminClient.cs:146-165`, `Account/AccountEndpoints.cs:97-119`). Ya exige una reautenticación reciente con segundo factor.

**Gateway y Caddy**

- Todo `POST` al realm comparte el límite `idp-login`, 20 por 60 s e IP (`api/src/SomosCotorra.Gateway/appsettings.json`, ruta `idp-login`; `GatewayOptions.cs:38-40`; `Program.cs:65-77`). Una ruta de YARP admite una sola política propia; el límite global sigue aparte.
- El gateway no registra URL con query (`LogPrivacy.cs`). El `Caddyfile` no tiene ninguna directiva `log`, así que no hay registro de accesos. Los errores de `reverse_proxy` sí podrían llevar la URL (sin verificar: Q6).
- Caddy ya envía `Referrer-Policy: strict-origin-when-cross-origin` (`infra/Caddyfile:48-55`) y la CSP de `/idp` no admite recursos externos (`:103`).

**Tema y clientes**

- Keycloakify 11.16.5 empaqueta un tema de correo nativo (FreeMarker) si existe `src/email/` en el proyecto del tema (`web/node_modules/keycloakify/src/bin/shared/buildContext.ts:507-517`). No hace falta otra dependencia.
- Las páginas sin versión propia salen con la de Keycloakify dentro del marco de la app (`web/idp-theme/src/login/KcPage.tsx:44-45`). `login-update-password` ya cumple el plan 007.
- La página de información solo enlaza a la app si Keycloak da una URL (`web/idp-theme/src/login/pages/Info.tsx:8-14`), y el cliente `cotorra-api` no tiene `baseUrl`. Sin cambios, al terminar no habría enlace de vuelta.
- El escritorio mantiene `/idp` dentro de la ventana por ser el mismo origen (`desktop/src-tauri/src/webview_policy.rs:19-27`). Un enlace abierto desde el cliente de correo va al navegador del sistema.
- `SharedKeycloak` arranca la imagen oficial sin el tema propio y sustituye las variables del JSON a mano (`api/tests/SomosCotorra.Api.Tests/Support/SharedKeycloak.cs:75-100`).

## Alternativas

| | A. Flujo nativo de Keycloak (elegida, D-01) | B. La API pide a Keycloak que envíe el enlace | C. Recuperación propia en la API |
|---|---|---|---|
| Quién crea el enlace | Keycloak | Keycloak (`execute-actions-email`) | La API |
| Segundo factor antes de cambiar | En el flujo (Q1) | No previsto; el enlace bastaría | Habría que construirlo |
| Código nuevo de seguridad | Poco: detectar el cambio | Endpoint público y seguimiento | Enlaces, SMTP, página y endpoint |
| Límite por cuenta | No | Sí | Sí |
| La API sabe cuándo terminó | Por la fecha de la credencial | Igual que A | En el acto |
| La contraseña pasa por la API | No | No | Sí |
| Dependencias | Ninguna en la API | Ninguna | Cliente SMTP |

B y C ganan el límite por cuenta. No compensa: B permitiría cambiar la contraseña solo con el buzón, que es lo que D-02 evita, y C duplica lo que Keycloak ya hace. El usuario aceptó A con D-02; B solo volvería a valorarse si la prueba de concepto descartara D-02.

## Recorrido

1. En la entrada de Keycloak, «¿La olvidaste?» abre la página del correo.
2. Keycloak responde lo mismo siempre. Si la cuenta existe y está habilitada, envía el correo.
3. La persona abre el enlace en el navegador que sea y supera el segundo factor. Sin segundo factor, se deniega.
4. Elige la contraseña nueva y ve «Contraseña cambiada», sin sesión abierta.
5. Vuelve a Cotorra, entra con la contraseña nueva y el segundo factor, y el callback cierra las sesiones antiguas antes de abrir la nueva. Si no entra, las cierra la reconciliación en 5 minutos como máximo.

## Incremento 0: prueba de concepto (T-01, T-02)

En un proyecto de compose aparte, con datos ficticios. Todo lo de esta tabla está **sin verificar** en Keycloak 26.8.2.

| Id | Pregunta | Si falla |
|---|---|---|
| Q1 | ¿Se puede pedir TOTP, passkey o código de recuperación en el flujo de recuperación, después del enlace y antes de la contraseña? | Parada: decide el usuario. Se le propondría que el enlace permita cambiar la contraseña, con la denegación de Q2 y el segundo factor al entrar |
| Q2 | ¿Se puede denegar tras el enlace a quien no tiene segundo factor, con un mensaje propio? | Parada: decide el usuario |
| Q3 | ¿Se puede forzar una nueva entrada (se cree que con la opción `force-login` del paso de envío)? ¿Queda sesión de SSO y con qué `acr`? | Parada: decide el usuario. Se le propondría seguir si la API rechaza esa entrada por `acr` |
| Q4 | ¿Cuentan los fallos del segundo factor en la recuperación para la protección de fuerza bruta? | El límite es el del gateway (RNF-02) |
| Q5 | Caducidad de 15 min, un solo uso, `GET` previo de un analizador, otro navegador y cambio de correo posterior | Se documenta cada desvío |
| Q6 | ¿Qué escriben Keycloak y Caddy en cada fallo (SMTP caído, destinatario rechazado, destino caído)? | Se silencia la categoría o se filtra `key` en Caddy |
| Q7 | ¿Qué diferencia de tiempo y de respuesta hay entre una cuenta que existe y otra que no, también con el SMTP caído? | Riesgo residual anotado; opción de poner un relé local |
| Q8 | ¿Se lee la contraseña SMTP del almacén de Keycloak desde un archivo? ¿Exige una opción al construir la imagen? ¿Crea Compose ese archivo desde el entorno, también si la variable falta? | La contraseña se guarda en el realm (D-11) |
| Q9 | ¿Cómo obtiene el script permiso de administrador en producción sin el administrador temporal (se cree que con `kc.sh bootstrap-admin service`), y se puede borrar esa cuenta después? | Lista de pasos por la consola, por el túnel SSH |
| Q10 | ¿Funciona el tema de correo con `emailTheme: cotorra`, y qué rutas de `POST` usa el flujo? | Se ajustan el tema o la ruta del gateway |

El resultado va a `poc.md`. T-02 es la puerta: el `supervisor` lo revisa y el usuario da su visto bueno a los resultados antes de seguir. La aceptación del plan (25-12-2026) no la sustituye.

## Incremento 1: la API cierra sesiones al cambiar la contraseña (T-03 a T-05)

No depende de la prueba de concepto y ya es útil: hoy, un restablecimiento desde la consola deja vivas las sesiones de la app.

- `User` gana `IdpPasswordChangedAt` (fecha, admite nulo), con una migración aditiva.
- Una clase pequeña en `Auth/Idp/` reúne la comparación y el cierre, para que la usen la reconciliación y el callback: rota el sello, revoca los refresh, cierra las sesiones de Keycloak (mejor esfuerzo), desconecta SignalR y, **solo si el sello se rotó**, guarda la fecha. Si algo falla antes, se reintenta en la siguiente pasada, como `DisableAsync`.
- **Reconciliación:** al final de una pasada no abortada, y solo en `oidc`, consulta la credencial de cada usuario vinculado y activo. Con la fecha guardada nula, la anota sin cerrar nada.
- **Callback, entrada:** compara `auth_time` con la fecha de la credencial, en segundos. Si es anterior o falta, no abre sesión. Si hay un cambio nuevo, cierra lo antiguo conservando la sesión de Keycloak actual y después abre la nueva. Sin la comparación de `auth_time`, un atacante con una sesión de SSO viva podría recuperar el acceso tras el cambio.
- **Callback, `update_password`:** tras el cierre actual, guarda la fecha nueva para que la reconciliación no cierre la sesión que se conservó. Si no puede leerla, esa sesión se cerrará en la siguiente pasada; es molesto, pero seguro.

Coste: una consulta más a Keycloak por entrada y una por usuario cada 5 minutos. Con 8 usuarios es asumible. La alternativa, leer los eventos de Keycloak, exigiría guardarlos (con correos) y dar más permisos a la cuenta de servicio.

## Incremento 2: SMTP, realm, entorno local y gateway (T-06 a T-09)

- **Compose:** variables `SMTP_*` en `keycloak`, sin valor obligatorio, para que `deploy.sh` siga funcionando sin ellas. La contraseña se monta como archivo para el almacén (Q8). Mailpit solo en el compose de desarrollo, con la imagen fijada por versión y digest.
- **`infra/keycloak/apply-recovery.sh`:** usa `kcadm.sh` dentro del contenedor. Orden: valida las variables, crea o corrige el flujo, fija SMTP, tema de correo y duración del enlace, y activa la función **al final**. Si algo falla a mitad en la primera ejecución, la función queda apagada. Admite `--check` y `--off`.
- **Flujo `cotorra reset credentials`:**
  1. elegir usuario (el correo);
  2. enviar el correo, con nueva entrada obligatoria (Q3);
  3. condicional: si tiene segundo factor, pedir TOTP, passkey o código;
  4. condicional: si no tiene ninguno, denegar;
  5. contraseña nueva.

  Sin el paso de fábrica que restablece el OTP.
- **Local:** `levantar-local.ps1` ejecuta el script tras el ajuste del realm `master`, con el administrador temporal que en local sí existe.
- **Gateway:** ruta `idp-reset` para los `POST` de `/idp/realms/cotorra/login-actions/reset-credentials`, con política propia (`IdpResetPermitLimit=10`, `IdpResetWindowSeconds=900`). El segundo factor puede enviarse a esa misma ruta (Q10): por eso son 10 y no 3.
- **Logs:** lo que Q6 haga necesario en `KC_LOG_LEVEL` y en el `Caddyfile`.

## Incremento 3: páginas y correo (T-10, T-11)

- `Login.tsx`: «¿La olvidaste?» si `realm.resetPasswordAllowed` y el correo no está oculto.
- Página propia `LoginResetPassword.tsx` y su titular en `Template.tsx`.
- `Info.tsx`: si Keycloak no da ninguna URL, enlace «Volver a Cotorra» a `/login` y el texto para la app de escritorio.
- `i18n.ts`: mensajes propios para el correo enviado, el fallo de envío y el enlace caducado.
- `web/idp-theme/src/email/`: plantillas HTML y de texto y mensajes en español. Marca solo con texto y colores en línea, que los clientes de correo sí admiten.

## Incremento 4: e2e, documentación y revisión final (T-12 a T-14)

`web/e2e/recuperacion.spec.ts` recorre el flujo real leyendo Mailpit. La documentación incluye la guía de activación.

## Incremento 5: activación en producción (T-15, T-16)

La hace el usuario, después del 28-12-2026 (D-14):

1. Elegir proveedor, verificar el dominio con SPF, DKIM y DMARC, desactivar el seguimiento de clics y aperturas y fijar un tope diario. Comprobar que el VPS puede salir por el puerto elegido (587 o 465).
2. Copia de seguridad y despliegue de la versión, con la función apagada. Esperar una pasada de reconciliación (5 min) para que se anoten las fechas de las contraseñas.
3. Rellenar `SMTP_*` en `infra/.env` y recrear Keycloak. Mientras reinicia no se puede entrar; las sesiones abiertas siguen.
4. Obtener el permiso temporal de administrador (Q9), ejecutar `--check`, el script y `--check` de nuevo, y borrar ese permiso.
5. Probar con la cuenta propia, revisar en las cabeceras del correo que SPF, DKIM y DMARC pasan, y buscar `@` en los logs.
6. Avisar a los usuarios: la recuperación exige el segundo factor, así que deben guardar sus códigos.

**Vuelta atrás:** `--off`, sin desplegar. Volver a la versión anterior de la API también es posible, porque la columna nueva no le afecta. Restaurar una copia anterior del realm pierde la configuración: se repite el paso 4.

**Relación con el plan 008:** `idp-migrate --report-local-gaps` ya lista las cuentas con la contraseña cambiada en Keycloak. Este plan no depende del incremento 7 (retirada de `local`) ni lo bloquea.

**Proveedor.** El usuario aceptó la recomendación, pero no ha nombrado proveedor, dominio ni remitente. La recomendación es un servicio de correo transaccional con SMTP autenticado y TLS, dominio propio, seguimiento desactivable, tope de envío y un plan gratuito suficiente para unas decenas de correos al mes. Si el dominio ya tiene buzones contratados, su SMTP también vale. No se recomienda enviar directamente desde el VPS: los correos suelen acabar en no deseado. Precios y condiciones no se han consultado.

## Archivos afectados

| Zona | Archivos |
|---|---|
| API | `api/src/SomosCotorra.Api/Auth/User.cs`, `Data/Migrations/` (nueva), `Auth/Idp/IdpReconciliationService.cs`, `Auth/Idp/` (clase nueva), `Auth/Oidc/OidcCallback.cs`; comentarios «no hay SMTP» de `KeycloakAdminClient.cs:63` e `IIdpAdminClient.cs:42` |
| Pruebas de la API | `IdpReconciliationTests.cs`, `OidcTests.cs`, `OidcAccountTests.cs`, `KeycloakRealTests.cs`, `Support/SharedKeycloak.cs` |
| Gateway | `appsettings.json`, `GatewayOptions.cs`, `Program.cs`; `RateLimitingTests.cs`, `RoutingTests.cs`, `LogPrivacyTests.cs`, `ConfigurationTests.cs` |
| Infraestructura | `infra/docker-compose.yml`, `infra/docker-compose.prod.yml`, `infra/.env.example`, `infra/env.prod.example`, `infra/keycloak.Dockerfile` y su `.dockerignore`, `infra/keycloak/apply-recovery.sh` (nuevo), `infra/levantar-local.ps1`, `infra/Caddyfile` (solo si Q6 lo exige) |
| Tema | `web/idp-theme/src/login/` (`KcPage.tsx`, `Template.tsx`, `i18n.ts`, `pages/Login.tsx`, `pages/Info.tsx`, `pages/LoginResetPassword.tsx` nuevo, `pages/access.test.tsx`), `web/idp-theme/src/email/` (nuevo), `web/idp-theme/src/emailTheme.test.ts` (nuevo) |
| E2e | `web/e2e/recuperacion.spec.ts` (nuevo), `web/e2e/keycloak.ts` |
| Documentación | `infra/PRODUCCION.md`, `infra/DESARROLLO-LOCAL.md`, `docs/referencia.md`, `README.md`, `AGENTS.md` |

`infra/keycloak/realm-cotorra.json`, `infra/deploy.sh`, `desktop/` y las páginas de acceso de `web/src/` no cambian.

## Riesgos y mitigación

| Riesgo | Mitigación |
|---|---|
| El buzón de una persona está comprometido o no es suyo | El segundo factor es obligatorio antes de cambiar nada (D-02, D-03) |
| Keycloak no permite el segundo factor en este flujo | Prueba de concepto antes de construir (Q1); si falla, decide el usuario |
| Un atacante con sesión abierta la conserva tras el cambio | Cierre en la entrada o en 5 min y comprobación de `auth_time` (RF-06) |
| La primera pasada cierra las sesiones de todos | Con la fecha guardada nula solo se anota |
| Envío masivo a una víctima | Límite por IP y tope del proveedor. Sin límite por cuenta: riesgo residual |
| Deducir si una cuenta existe por el tiempo o por un fallo de SMTP | Texto único y medida en Q7. Puede quedar un riesgo residual |
| El enlace o un correo acaban en logs | Prueba con fallos provocados (Q6) y búsqueda en todos los logs |
| El proveedor reescribe los enlaces | Seguimiento desactivado y comprobado en un correo real |
| Error a mitad del script en producción | Activa la función al final, es idempotente y tiene `--check` y `--off` |
| Recuperaciones durante la ventana de reversión | Activar después del 28-12-2026 (D-14) |
| Personas sin segundo factor sin ayuda propia | Mensaje claro y procedimiento de administrador en la guía |
| Correos en no deseado | SPF, DKIM y DMARC, y aviso en la página |

## Verificación

- API: `dotnet build api/SomosCotorra.slnx` y `dotnet test api/SomosCotorra.slnx` (necesita Docker).
- Gateway: `dotnet test api/tests/SomosCotorra.Gateway.Tests/SomosCotorra.Gateway.Tests.csproj`.
- Web y tema, desde `web/`: `npm run build`, `npm run lint` y `npm test`. El JAR, con `docker build -f infra/keycloak.Dockerfile .` desde la raíz.
- Script: contra un Keycloak limpio y otro ya configurado, con `--check`, `--off` y un fallo provocado.
- Compose de producción: `docker compose -f infra/docker-compose.prod.yml config` con y sin `SMTP_*`.
- Fugas: `node .githooks/scan-leaks.mjs --all`.
- E2e en `oidc`, con el compose local (`npm run test:e2e`):
  1. recuperación completa con TOTP: la contraseña nueva entra, la antigua no, y otra sesión abierta de la cuenta vuelve a `/login`;
  2. recuperación con un código de recuperación;
  3. los segundos factores siguen siendo los mismos;
  4. cuenta sin segundo factor: se deniega y la contraseña anterior sigue valiendo;
  5. correo inexistente: misma pantalla y ningún correo en Mailpit;
  6. enlace ya usado: no permite otro cambio;
  7. enlace abierto en otro navegador.
- Manual del usuario: el recorrido desde la app de escritorio y la recepción real en producción.

## Orden de entrega

Cada incremento se revisa con `supervisor`, con un máximo de dos vueltas de corrección; después, se consulta al usuario.

1. Incremento 0: prueba de concepto y puerta. El incremento 1 puede ir en paralelo.
2. Incremento 1: cierre de sesiones en la API.
3. Incremento 2: SMTP, realm, local y gateway.
4. Incremento 3: páginas y correo.
5. Incremento 4: e2e, documentación y revisión final.
6. Incremento 5: activación en producción, por el usuario.
