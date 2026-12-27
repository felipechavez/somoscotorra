# Recuperación de contraseña por correo: diseño técnico

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [tasks.md](tasks.md) · [poc.md](poc.md)

## Hechos del código que condicionan el diseño

**Realm e infraestructura**

- El realm admite el correo como usuario, no lo verifica y tiene la recuperación apagada (`infra/keycloak/realm-cotorra.json:12-16`). No define `resetCredentialsFlow` ni `smtpServer`, así que usaría el flujo de recuperación de fábrica de Keycloak.
- El segundo factor ya está descrito en el subflujo `cotorra second factor` (`realm-cotorra.json:237-272`). La condición «no tiene ninguno» existe como `conditional-credential` con la configuración `cotorra second factor missing` (`:280-285` y `:388-394`), y `deny-access-authenticator` ya se usa en otro flujo (`:371`).
- El realm se importa una sola vez; cambiar el JSON no cambia uno ya importado (`infra/PRODUCCION.md:444-445`; `poc.md` del plan 008, P11). El plan 008 aplicó esos cambios a mano por la consola (`infra/PRODUCCION.md:507-512`) o con `kcadm.sh` dentro del contenedor (`:485-489`, `infra/levantar-local.ps1:169`).
- La cuenta de servicio de la API no puede modificar el realm: 403 a propósito (`infra/PRODUCCION.md:512`).
- En producción el administrador temporal está borrado y el actual tiene MFA (`.claude/plans/008-integracion-keycloak/tasks.md:10`). La activación no puede contar con `KC_BOOTSTRAP_ADMIN_*`.
- La API ya tiene comandos de administración que no levantan el servidor web (`api/src/SomosCotorra.Api/Auth/Idp/IdpCommandHost.cs:34`, `IdpAdminCommand.cs:27-51`), con códigos de salida 0, 1, 2 y 64, y la guía ya los usa con `docker compose run --rm` (`infra/PRODUCCION.md:533-545`). `KeycloakAdminClient` solo sabe entrar con la cuenta del realm `cotorra` (`KeycloakAdminClient.cs:373`).
- La copia de seguridad incluye `keycloak.dump`, con la configuración del realm, y la guía recomienda cifrarla solo si el destino no es de confianza (`infra/PRODUCCION.md:714-763`).
- La imagen de Keycloak fija al construirse la base de datos, la ruta `/idp` y el estado de salud, y arranca con `--optimized` (`infra/keycloak.Dockerfile:12-14`). El almacén también es una opción de construcción: con la imagen actual, `KC_VAULT=file` impide arrancar (Q8).
- El log de Keycloak ya sale en JSON (`infra/docker-compose.yml:195`, `infra/docker-compose.prod.yml:300`), que es lo que necesita el ajuste de D-21.
- El despliegue usa `up -d --build --wait` (`infra/deploy.sh:146`). Eso no recrea Keycloak si solo cambia la contraseña SMTP (Q8).

**API** (antes del incremento 1; las líneas de `OidcCallback.cs` e `IdpReconciliationService.cs` son las de `da6bdf3`)

- El callback abre sesión solo con `acr` de nivel 2 (`api/src/SomosCotorra.Api/Auth/Oidc/OidcCallback.cs:81-87` y `:234-236`). En una entrada normal no compara `auth_time` (`:162-165`), aunque sí en la reautenticación (`:143-154`).
- El cambio de contraseña desde la app rota el sello, revoca las demás familias, desconecta SignalR y cierra las demás sesiones de Keycloak (`OidcCallback.cs:174-202`). Un cambio hecho fuera de ese camino no lo detecta nadie.
- La reconciliación corre cada 5 minutos en `dual` y `oidc` (`Auth/Idp/IdpReconciliationService.cs:38-53`, `Common/Options.cs:59`) y `DisableAsync` ya tiene el patrón de cierre (`IdpReconciliationService.cs:167-187`).
- `ListCredentialsAsync` ya devuelve la fecha de cada credencial sin leer el secreto (`Auth/Idp/KeycloakAdminClient.cs:207-223`). Que `createdDate` cambia al cambiar la contraseña lo cubre `KeycloakRealTests.cs:199`; que no cambia con el rehash a Argon2 lo comprobó la prueba de concepto del plan 008 (P4).
- El JWT caduca a los 15 minutos (`Common/Options.cs:11`), pero lleva la huella del sello y se comprueba en cada petición (`Auth/SessionValidator.cs:16-32`): al rotarlo deja de valer en el acto.
- `DisconnectUserAsync` solo cierra conexiones de SignalR, no participantes de LiveKit (`Realtime/RealtimeNotifier.cs:197-208`).
- El cambio de correo actualiza primero Keycloak y no envía `emailVerified` (`KeycloakAdminClient.cs:146-165`, `Account/AccountEndpoints.cs:97-119`). Ya exige una reautenticación reciente con segundo factor.

**Gateway y Caddy**

- Todo `POST` al realm comparte el límite `idp-login`, 20 por 60 s e IP (`api/src/SomosCotorra.Gateway/appsettings.json`, ruta `idp-login`; `GatewayOptions.cs:38-40`; `Program.cs:65-77`). Una ruta de YARP admite una sola política propia; el límite global sigue aparte.
- El gateway no registra URL con query (`LogPrivacy.cs`). El `Caddyfile` no tiene ninguna directiva `log`, así que no hay registro de accesos. Los errores de `reverse_proxy` sí llevan la petición completa: con el gateway parado, el valor de `key` sale en la URL y en `Referer` (Q6). Ese valor es un JWT sin cifrar que contiene el correo.
- El 429 del gateway es un JSON con `ProblemDetails`, no una página (`Program.cs:79-87`). Ya pasa hoy con el límite de formularios.
- Caddy ya envía `Referrer-Policy: strict-origin-when-cross-origin` (`infra/Caddyfile:48-55`) y la CSP de `/idp` no admite recursos externos (`:103`).

**Tema y clientes**

- Keycloakify 11.16.5 empaqueta un tema de correo nativo (FreeMarker) si existe `src/email/` en el proyecto del tema (`web/node_modules/keycloakify/src/bin/shared/buildContext.ts:507-517`). No hace falta otra dependencia.
- Las páginas sin versión propia salen con la de Keycloakify dentro del marco de la app (`web/idp-theme/src/login/KcPage.tsx:44-45`). `login-update-password` ya cumple el plan 007.
- La página de información solo enlaza a la app si Keycloak da una URL (`web/idp-theme/src/login/pages/Info.tsx:8-14`), y el cliente `cotorra-api` no tiene `baseUrl`. La de error depende también de `baseUrl` (`pages/Error.tsx:9`). Sin cambios, ni al terminar ni con el enlace caducado, usado o denegado habría forma de volver (comprobado en Q2, Q3 y Q5).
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

B y C ganan el límite por cuenta. No compensa: B permitiría cambiar la contraseña solo con el buzón, que es lo que D-02 evita, y C duplica lo que Keycloak ya hace. El usuario aceptó A con D-02, y la prueba de concepto confirmó que A la cumple sin extensiones (Q1).

## Recorrido

1. En la entrada de Keycloak, «¿La olvidaste?» abre la página del correo.
2. Keycloak responde lo mismo siempre. Si la cuenta existe y está habilitada, envía el correo.
3. La persona abre el enlace en el navegador que sea y supera el segundo factor. Sin segundo factor, se deniega.
4. Elige la contraseña nueva y ve «Contraseña cambiada», sin sesión abierta.
5. Vuelve a Cotorra, entra con la contraseña nueva y el segundo factor, y el callback cierra las sesiones antiguas antes de abrir la nueva. Si no entra, las cierra la siguiente reconciliación, en 5 minutos como máximo si Keycloak responde.

## Incremento 0: prueba de concepto (T-01, T-02)

Hecho el 26-12-2026, en un proyecto de compose aparte y con datos ficticios. El detalle y la evidencia están en [poc.md](poc.md).

| Id | Pregunta | Resultado en Keycloak 26.8.2 | Efecto en el diseño |
|---|---|---|---|
| Q1 | ¿Segundo factor después del enlace y antes de la contraseña? | Sí, con TOTP, código de recuperación y passkey (virtual) | D-02 se cumple sin extensiones |
| Q2 | ¿Denegar a quien no tiene segundo factor, con mensaje propio? | Sí | D-03 se cumple. Hay que añadir la vuelta en la página de error (T-10) |
| Q3 | ¿Forzar una nueva entrada? | Sí, solo con `force-login=true`. Las sesiones anteriores siguen vivas | El comando lo fija y lo comprueba (T-07). RF-06 es necesario |
| Q4 | ¿Cuentan los fallos para la fuerza bruta? | Sí: cinco bloquean la cuenta 15 min | Riesgo asumido (D-22) |
| Q5 | Caducidad, un uso, analizador, otro navegador, cambio de correo | Cumple, con dos desvíos | Los dos desvíos están asumidos (D-22) |
| Q6 | ¿Qué queda en los logs? | Keycloak puede escribir la dirección, y Caddy, el valor de `key` | Dos ajustes en T-06: sin trazas de excepción (D-21) y filtro en Caddy |
| Q7 | ¿Se distingue si la cuenta existe? | Misma respuesta. Unos 10 s más con el SMTP colgado | Riesgo asumido, sin relé local (D-22) |
| Q8 | ¿Contraseña SMTP en el almacén? | Sí, con `--vault=file` al construir y `configs.content` | D-11 se mantiene (T-06) |
| Q9 | ¿Permiso de administrador en producción? | Sí, desde un contenedor aparte y sin parar Keycloak | Paso 4 del incremento 5 |
| Q10 | ¿Tema de correo y rutas? | El tema funciona. Repetir el `GET` reenvía el correo | El límite cuenta todos los métodos (D-09, T-08) |

La puerta (T-02) se cerró el 26-12-2026: el `supervisor` aprobó `poc.md` en la segunda vuelta y el usuario dio su visto bueno y aceptó las tres recomendaciones ([intent.md](intent.md)).

**Sin comprobar todavía**, con la tarea que lo cubre:

| Pendiente | Tarea |
|---|---|
| RF-06 en un navegador real, y un cambio propio con passkey como segundo factor | T-12 |
| Cancelar o fallar la passkey, y la espera real de 15 minutos | T-12 |
| Versión de Compose del VPS y salida SMTP desde él | T-15 |
| SMTP con TLS y proveedor real; memoria del contenedor temporal en el VPS; passkey en un dispositivo real; escritorio, Firefox y Safari | T-16 |

Ya comprobado en el incremento 2: el límite definitivo del gateway (T-08); el comando de la API, su contenedor en la red de Keycloak y el orden del flujo en PostgreSQL (T-07); y que el enlace de 900 s sigue sirviendo pasados los 600 s del plazo de entrada (a los 615, 640, 862 y 870 s).

## Incremento 1: la API cierra sesiones al cambiar la contraseña (T-03 a T-05)

Hecho el 26-12-2026 y aprobado por el `supervisor`. No depende del resto y **puede desplegarse antes**: sin él, un restablecimiento desde la consola deja vivas las sesiones de la app.

- `User` tiene `IdpPasswordChangedAt` (fecha, admite nulo), con una migración aditiva.
- `Auth/Idp/IdpPasswordChanges.cs` reúne la comparación y el cierre, y la usan la reconciliación y el callback:
  - En una transacción, reclama el cambio con un `UPDATE` condicional que guarda la fecha, rota el sello y revoca todos los refresh. Si la reconciliación y una entrada coinciden, solo una cierra. Si el sello no se puede rotar, no se guarda nada y se reintenta en la siguiente pasada.
  - Después desconecta SignalR y cierra las sesiones de Keycloak (mejor esfuerzo), salvo la actual y las iniciadas desde el segundo del cambio (D-25; `IdpPasswordChanges.cs:81`, `OidcCallback.cs:289`).
  - Una fecha más antigua que la guardada no cierra nada ni la sustituye.
- **Reconciliación:** al final de una pasada no abortada, y solo en `oidc`, consulta la credencial de cada usuario vinculado y activo. Con la fecha guardada nula, la anota sin cerrar nada.
- **Callback, entrada:** compara `auth_time` con la fecha de la credencial, en segundos, o con la guardada si es posterior o si la lectura falla (`OidcCallback.cs:123-133`). Si `auth_time` es anterior o falta, no abre sesión. Si hay un cambio nuevo, cierra lo antiguo y después abre la nueva. Sin esta comparación, un atacante con una sesión de SSO viva podría recuperar el acceso tras el cambio.
- **Callback, `update_password`:** `kc_action_status` viaja en la URL y se puede falsear. Por eso la fecha nueva solo se guarda, y la sesión actual solo sobrevive a la siguiente pasada, si `auth_time` es entre 0 y 2 s posterior a la credencial, la fecha se pudo leer y el sello se rotó (`OidcCallback.cs:229` y `:242-244`). Si no, la cierra la siguiente pasada; es molesto, pero seguro. Si la reconciliación pasa entre el cambio y el callback, también se cierra.
- **`auth_time` en Keycloak 26.8.2** se fija al terminar el flujo. Por eso no se rechaza a quien cambia una contraseña temporal u obligatoria al entrar, y por lo mismo se admite una entrada a medias (D-23).

Queda fuera la renovación simultánea del refresh (D-24). El riesgo de la entrada a medias existe desde que se despliega este incremento con una ventana de 30 minutos: la mitigación de 10 no llega hasta ejecutar el comando de T-07.

Coste: una consulta más a Keycloak por entrada y una por usuario cada 5 minutos. Con 8 usuarios es asumible. La alternativa, leer los eventos de Keycloak, exigiría guardarlos (con correos) y dar más permisos a la cuenta de servicio.

## Incremento 2: SMTP, realm, entorno local y gateway (T-06 a T-09)

- **Compose:** las variables `SMTP_*`, salvo la contraseña, van solo en el servicio `keycloak-recovery`, sin valor obligatorio, para que `deploy.sh` siga funcionando sin ellas. T-06 las dejó en `keycloak`, donde las leía el script; T-07 las mueve. Keycloak no las usa: lee el SMTP del realm.
- **Mailpit:** solo en el compose de desarrollo, con la imagen de la prueba de concepto: `axllent/mailpit:v1.35.1@sha256:1f1a10999bb1ff72519f4d2693b1e08d878dd90f3beeb6abb5ecf1889f960721`.
- **Contraseña SMTP, en los dos compose:**
  - `infra/keycloak.Dockerfile` construye con `--vault=file`.
  - Un `configs` con `content: ${SMTP_PASSWORD:-}` se monta como `cotorra_smtp-password` en el directorio que indica `KC_VAULT_DIR`. El realm solo guarda `${vault.smtp-password}`.
  - No se usa `secrets.environment`: sin la variable, `up` falla, en contra de RF-11.
  - Cambiar la contraseña exige `docker compose up -d --force-recreate keycloak`. Ni `up -d` ni un despliegue la aplican, y los correos fallarían mientras la persona ve el mensaje normal.
- **Logs:**
  - `QUARKUS_LOG_CONSOLE_JSON_EXCLUDED_KEYS=exception` en `keycloak`, en los dos compose, con un comentario que pida repetir la prueba al actualizar. `KC_LOG_LEVEL` no cambia.
  - En el bloque global de `infra/Caddyfile`, un `log default` que sustituye el valor de `key` por `REDACTED` en la URL y en `Referer`. El bloque probado está en [poc.md](poc.md), Q6.
- **Comando `idp-admin recovery`** (D-27), en `api/`:
  - Una clase nueva en `Auth/Idp/`, despachada desde `IdpAdminCommand`, con un cliente HTTP propio y pequeño para la Admin API REST. Acciones: `--apply`, `--check` y `--off` (D-31). Códigos de salida: los de RF-08.
  - No amplía `IIdpAdminClient` ni los permisos de `cotorra-admin`, no usa la base de datos ni pide su cadena de conexión, y no añade dependencias. Reutiliza `IdpAdmin:BaseUrl` e `IdpAdmin:Realm`. Sus opciones se enlazan solo en `IdpCommandHost`, no en `Program.cs`: la API en servicio no las conoce. `CheckIdpConfig` exige la cuenta `cotorra-admin`, así que el comando lleva su propia comprobación.
  - Pide el token en el realm `master` y lo renueva una vez ante un 401. Su tope de tiempo es mayor que los 3 s de las llamadas normales. Los errores usan mensajes fijos, sin URL, cuerpo ni valores.
  - Orden de `--apply`: valida todas las variables antes de la primera petición; apaga la función, salvo que el realm ya use el flujo correcto; crea o reconstruye el flujo (si está vinculado, antes vincula `cotorra reset closed`, que deniega todo); lo vincula; fija SMTP, tema de correo y duraciones; y activa **al final**.
  - El realm se escribe entero: se lee, se cambia solo lo de RF-08 y se guarda. Una escritura parcial borró atributos existentes durante el incremento 2.
  - `SMTP_USER` y la contraseña van juntos: con uno solo, falla. Sin ninguno (Mailpit) no hay autenticación, y no se deja la referencia al almacén. Con la referencia y la contraseña vacía, Keycloak arranca pero el envío falla con `java.io.IOException: Is a directory` (lo comprobó el `supervisor`).
  - La duración se fija con el atributo de realm `actionTokenGeneratedByUserLifespan.reset-credentials=900`, que solo afecta a la recuperación, y no con el valor general.
  - Fija `accessCodeLifespanLogin=600` (D-23), que hoy no está en el JSON del realm y vale 1800 s por defecto. Afecta a toda la entrada, incluida el alta del segundo factor. `--check` lo comprueba y `--off` no lo cambia (D-26).
  - Si `accessCodeLifespanUserAction` supera a ese plazo, un enlace vigente daría 400: `--check` falla y `--apply` avisa (D-28).
- **Servicio `keycloak-recovery`** (D-29), en los dos compose, con la misma `build` que `api`:
  - `profiles: ["recovery"]`: ni `up` ni `deploy.sh` lo construyen o arrancan. `docker compose run` activa solo el perfil del servicio que se le pide. En producción `keycloak` pertenece al perfil `idp`, que debe estar activo (`COMPOSE_PROFILES=idp`): si no, Compose rechaza el archivo (comprobado con `config`).
  - `entrypoint: ["dotnet", "SomosCotorra.Api.dll", "idp-admin", "recovery"]` y `network_mode: "service:keycloak"`, con `IdpAdmin__BaseUrl=http://localhost:8080/idp`. La credencial del administrador no cruza la red de Docker.
  - Su entorno lleva solo la dirección y el realm, las `SMTP_*` no secretas, el indicador de contraseña y la credencial. Ningún secreto de la API.
- **Credencial del administrador**, siempre por entorno:
  - Producción: `Recovery__AdminClientId` y `Recovery__AdminClientSecret: ${RECOVERY_ADMIN_SECRET-}`, de una cuenta de servicio creada con `bootstrap-admin` en un contenedor aparte y borrada después. Una cuenta creada a mano necesita además el ámbito `kc-admin-api`.
  - Desarrollo: `Recovery__AdminUsername` y `Recovery__AdminPassword`, del administrador local que `infra/.env` ya define (`KEYCLOAK_ADMIN_BOOTSTRAP_PASSWORD`). Solo en este servicio, nunca en `api`.
- **Indicador de contraseña SMTP** (D-30): `Recovery__SmtpPasswordReady: ${RECOVERY_SMTP_PASSWORD_READY-}`. Quien ejecuta el comando lo lee antes del Keycloak en marcha: vale `true` si la ruta del almacén es un archivo y no está vacío. Hay que mirar las dos cosas: con la contraseña vacía, Docker crea ahí un directorio (Q8). El comando está en el paso 4 del incremento 5. Alternativas descartadas:

  | Alternativa | Por qué no |
  |---|---|
  | `${SMTP_PASSWORD:+true}` en el compose | Mira `infra/.env`, no Keycloak: si no se recreó, quedaría la referencia sin contraseña |
  | Montar el mismo `configs` en este servicio | La contraseña llegaría a un contenedor de la API |
  | `testSMTPConnection` de Keycloak | Envía un correo, exige que el administrador tenga dirección y no se ha probado con el almacén |

- **Ejecución en desarrollo** (`levantar-local.ps1`, paso 5c): leer el indicador y después

  ```
  docker compose -f infra/docker-compose.yml run --rm --build --no-deps -T keycloak-recovery --apply
  ```

  `--build` hace falta porque `run` no reconstruye una imagen que ya existe. `--no-deps`, porque `run` recrea las dependencias cuya configuración ha cambiado, y eso reiniciaría Keycloak.
- **Se retira:** `infra/keycloak/apply-recovery.sh`, su copia en `infra/keycloak.Dockerfile` y en el `.csproj` de pruebas, y `ScriptAsync`, `KC_OPTS` y los ajustes de arranque de Java de `SharedKeycloak`. `--vault=file`, `KC_VAULT_DIR`, `configs` y lo demás de T-06 se quedan.
- **Pruebas:**
  - Con un doble HTTP, sin Docker (como `KeycloakAdminClientTests.cs:27-46`): validación, uso, credenciales, errores de Keycloak, orden de las escrituras, fallo en cada una y prioridades.
  - Con Keycloak real, pocas: recorrido completo, fallo a mitad con reanudación y cuenta de servicio temporal. Mejor en un realm importado con otro nombre, para no reimportar `cotorra`.
  - Se restauran las tandas (`ParallelGroup` y la clase `Tandas`): sin ellas aparecieron tiempos agotados en Keycloak.
  - Meta: suite en 213 s o menos sin carga (RNF-05). Medido: 234 s de media, frente a 232 s de `HEAD` en las mismas condiciones (T-07).
- **Flujo `cotorra reset credentials`** (`basic-flow`, como sus subflujos). La estructura es la probada en [poc.md](poc.md), también creada con la Admin API REST. Cada paso lleva `priority` explícita, creciente dentro de su nivel (posición × 10), y toda actualización de un paso la vuelve a enviar: sin ella, Keycloak la deja en 0 y en PostgreSQL el orden depende de las filas. H2 (`start-dev`) no muestra el fallo, así que las pruebas leen las prioridades:

  | Orden | Paso | Requisito | Configuración |
  |---|---|---|---|
  | 1 | `reset-credentials-choose-user` | `REQUIRED` | |
  | 2 | `reset-credential-email` | `REQUIRED` | `force-login`: `true` (de fábrica es `only-federated`, que abriría sesión) |
  | 3 | Subflujo `cotorra reset second factor` | `CONDITIONAL` | |
  | 3.1 | `conditional-user-configured` | `REQUIRED` | |
  | 3.2 | `auth-otp-form` | `ALTERNATIVE` | |
  | 3.3 | `webauthn-authenticator` | `ALTERNATIVE` | |
  | 3.4 | `auth-recovery-authn-code-form` | `ALTERNATIVE` | |
  | 4 | Subflujo `cotorra reset no second factor` | `CONDITIONAL` | |
  | 4.1 | `conditional-credential` | `REQUIRED` | Credenciales `otp##webauthn##recovery-authn-codes`, con `included` en `false` |
  | 4.2 | `deny-access-authenticator` | `REQUIRED` | `denyErrorMessage`: el texto de RF-04 |
  | 5 | `reset-password` | `REQUIRED` | |

  Sin `reset-otp`, el paso de fábrica que restablece el OTP.
- **Local:** `levantar-local.ps1` ejecuta el comando tras el ajuste del realm `master`, con el administrador temporal que en local sí existe.
- **Gateway:** ruta `idp-reset` para **todos los métodos** de `/idp/realms/cotorra/login-actions/reset-credentials`, con política propia (`IdpResetPermitLimit=10`, `IdpResetWindowSeconds=900`).
  - Cuenta los `GET` porque repetir el de la página reenvía el correo: 40 en 1,1 s tras un solo `POST` (Q10). Con el límite simulado, 1 `POST` y 40 `GET` dieron 9 correos y 32 respuestas 429.
  - Son 10 y no 3 porque la apertura de la página y el segundo factor usan la misma ruta: un recorrido gasta entre 3 y 5 peticiones, así que caben 2 o 3 por IP y ventana.
  - El enlace del correo (`GET login-actions/action-token`) y la contraseña nueva (`POST login-actions/required-action`) van por otras rutas y no gastan este cupo.

## Incremento 3: páginas y correo (T-10, T-11)

- `Login.tsx`: «¿La olvidaste?» si `realm.resetPasswordAllowed` y el correo no está oculto.
- Página propia `LoginResetPassword.tsx` y su titular en `Template.tsx`.
- `Info.tsx`: si Keycloak no da ninguna URL, enlace «Volver a Cotorra» a `/login` y el texto para la app de escritorio. Al terminar, Keycloak muestra «Cuenta actualizada» sin ningún enlace (Q3): el tema lo cambia por «Contraseña cambiada».
  - No es un mensaje global del tema: lo decide `Info.tsx`, con el encabezado `accountUpdatedTitle` y el cliente `cotorra-api`. Como texto global también salía al terminar las acciones que envía un administrador, que llegan con el cliente `_system` y conservan «Cuenta actualizada».
  - Límite conocido: también sale si alguien llama a mano a la Admin API (`send-verify-email` o `execute-actions-email`) con `client_id=cotorra-api`. Ni la consola ni el repositorio lo hacen.
- `Error.tsx`: el mismo enlace cuando Keycloak no da ninguna URL. Es la página del enlace caducado, usado o denegado; desde `/login` se vuelve a la entrada y se pide otro.
- `i18n.ts`: mensajes propios para el correo enviado, el enlace caducado y el usado, estos dos con cómo pedir otro (D-35). Los mensajes `success` van en un recuadro, clase `kc-notice` (D-34). No hay mensaje de fallo de envío: Keycloak responde lo mismo aunque falle (Q7).
- `web/idp-theme/src/email/`: `theme.properties` (`parent=base`), `html/password-reset.ftl`, `text/password-reset.ftl` y `messages/messages_es.properties`, la estructura que funcionó en Q10. Marca solo con texto y colores en línea, que los clientes de correo sí admiten.

## Incremento 4: e2e, documentación y revisión final (T-12 a T-14)

`web/e2e/recuperacion.spec.ts` recorre el flujo real leyendo Mailpit. La documentación incluye la guía de activación.

## Incremento 5: activación en producción (T-15, T-16)

La hace el usuario, después del 28-12-2026 (D-14):

1. Elegir proveedor, verificar el dominio con SPF, DKIM y DMARC, desactivar el seguimiento de clics y aperturas y fijar un tope diario. Comprobar que el VPS puede salir por el puerto elegido (587 o 465). Aparte, y **antes de desplegar cualquier versión que incluya T-06**, comprobar que la versión de Compose del VPS admite `configs.content`, `network_mode: service:` y `run --build` (la prueba de concepto usó la 5.8.1): si no admite lo primero, fallaría el despliegue entero, no solo esta función.
2. Copia de seguridad y despliegue de la versión, con la función apagada. Entrar una vez justo después, porque si Keycloak no enviara `auth_time` se rechazarían todas las entradas. Esperar la primera pasada de reconciliación completa (5 min desde el arranque, más si Keycloak falla) para que se anoten las fechas de las contraseñas. Estos dos pasos valen también si el incremento 1 se despliega antes.
3. Rellenar `SMTP_*` en `infra/.env` y recrear Keycloak con `docker compose -f infra/docker-compose.prod.yml up -d --force-recreate keycloak`. Sin `--force-recreate`, un cambio de contraseña no se aplica. Mientras reinicia no se puede entrar; las sesiones abiertas siguen.
4. Obtener el permiso temporal de administrador, ejecutar `--check`, `--apply` y `--check` de nuevo, y borrar ese permiso. Es lo mismo que se aprobó, pero la activación corre en un contenedor de un solo uso de la imagen de la API y no dentro del de Keycloak. Los comandos, ensayados en una pila de producción aislada (T-07), no en el VPS:

   ```
   DC="docker compose -f infra/docker-compose.prod.yml"
   export RECOVERY_ADMIN_SECRET="$(openssl rand -hex 32)"
   $DC run --rm --no-deps -T -e RECOVERY_ADMIN_SECRET \
     -e KC_DB=postgres -e KC_HEALTH_ENABLED=true -e KC_HTTP_RELATIVE_PATH=/idp -e KC_VAULT=file \
     keycloak bootstrap-admin service --optimized --client-id=cotorra-recovery-tmp \
     --client-secret:env=RECOVERY_ADMIN_SECRET --no-prompt
   export RECOVERY_SMTP_PASSWORD_READY="$($DC exec -T keycloak bash -c 'f="$KC_VAULT_DIR/cotorra_smtp-password"; [ -f "$f" ] && [ -s "$f" ] && echo true')"
   $DC run --rm --build --no-deps -T keycloak-recovery --check
   $DC run --rm --no-deps -T keycloak-recovery --apply
   $DC run --rm --no-deps -T keycloak-recovery --check
   # Borra la cuenta temporal. El último --check tiene que decir «estado 401».
   $DC exec -T -e RECOVERY_ADMIN_SECRET keycloak bash -c 'set -e; K=/opt/keycloak/bin/kcadm.sh; C="--config /tmp/recovery-kcadm.config"; trap "rm -f /tmp/recovery-kcadm.config" EXIT; KC_CLI_CLIENT_SECRET="$RECOVERY_ADMIN_SECRET" $K config credentials --server http://localhost:8080/idp --realm master --client cotorra-recovery-tmp $C; ID=$($K get clients -r master -q clientId=cotorra-recovery-tmp --fields id --format csv --noquotes $C); $K delete clients/$ID -r master $C'
   $DC run --rm --no-deps -T keycloak-recovery --check
   unset RECOVERY_ADMIN_SECRET RECOVERY_SMTP_PASSWORD_READY
   ```

   - El primer `--check` sale con 1 porque aún falta todo: es lo esperado.
   - La cuenta temporal se crea en un **contenedor aparte**, con las mismas opciones con que se construyó la imagen y el secreto solo por entorno ([poc.md](poc.md), Q9). `-e` sin valor toma la variable de la shell.
   - El indicador se exporta siempre antes del primer `keycloak-recovery`. Sin él, con `SMTP_USER`, el comando falla. Sin él y sin `SMTP_USER`, aunque haya `SMTP_PASSWORD`, no avisa y configura el correo sin autenticación.
   - **Nunca** se ejecuta `kc.sh bootstrap-admin` dentro del contenedor en marcha: reconstruye la imagen por dentro y `/idp` da 404 al reiniciarlo.
   - **La cuenta temporal se borra siempre, también si el bloque se interrumpe:** tiene rol de administrador en `master`. El borrado va antes del `unset`, porque usa ese secreto. Si el secreto se ha perdido, se borra el cliente `cotorra-recovery-tmp` del realm `master` por la consola.
   - El borrado se confirma con «estado 401» en el último `--check`. No basta con que salga con 2: sin la variable del secreto también sale con 2, con otro mensaje.
   - Memoria: el contenedor aparte es una segunda JVM, y el borrado arranca `kcadm.sh` dentro del de Keycloak, que en local llegó a 668 MiB de su límite de 1 GiB (por muestreo y sin usuarios). En el VPS está sin medir: antes hay que comprobar la memoria libre.
5. Probar con la cuenta propia, revisar en las cabeceras del correo que SPF, DKIM y DMARC pasan, y buscar `@` y `key=ey` en los logs.
6. Avisar a los usuarios: la recuperación exige el segundo factor, así que deben guardar sus códigos, y la entrada tiene que completarse en 10 minutos.

**Vuelta atrás:** `keycloak-recovery --off`, sin desplegar. Necesita otra vez el permiso temporal del paso 4; en una urgencia es más rápido apagar «Forgot password» en la consola, con el administrador que ya existe. El plazo de entrada se queda en 10 minutos (D-26). Volver a la versión anterior de la API también es posible, porque la columna nueva no le afecta, pero esa imagen no trae el comando: primero `--off`, o apagar por la consola. Si se vuelve a una imagen de Keycloak anterior, primero `--off`: esa imagen no trae el almacén ni el tema de correo. Restaurar una copia anterior del realm pierde la configuración: se repite el paso 4.

**Relación con el plan 008:** `idp-migrate --report-local-gaps` ya lista las cuentas con la contraseña cambiada en Keycloak. Este plan no depende del incremento 7 (retirada de `local`) ni lo bloquea.

**Proveedor.** El usuario aceptó la recomendación, pero no ha nombrado proveedor, dominio ni remitente. La recomendación es un servicio de correo transaccional con SMTP autenticado y TLS, dominio propio, seguimiento desactivable, tope de envío y un plan gratuito suficiente para unas decenas de correos al mes. Si el dominio ya tiene buzones contratados, su SMTP también vale. No se recomienda enviar directamente desde el VPS: los correos suelen acabar en no deseado. Precios y condiciones no se han consultado.

## Archivos afectados

| Zona | Archivos |
|---|---|
| API | `api/src/SomosCotorra.Api/Auth/User.cs`, `Data/Migrations/` (nueva), `Auth/Idp/IdpReconciliationService.cs`, `Auth/Idp/` (clase nueva), `Auth/Oidc/OidcCallback.cs`; para el comando, `Auth/Idp/` (clases nuevas), `Auth/Idp/IdpAdminCommand.cs`, `Auth/Idp/IdpCommandHost.cs` y, si hace falta, `Common/Options.cs`; comentarios «no hay SMTP» de `KeycloakAdminClient.cs:63` e `IIdpAdminClient.cs:42` |
| Pruebas de la API | `IdpReconciliationTests.cs`, `OidcTests.cs`, `OidcAccountTests.cs`, `KeycloakRealTests.cs`, `Support/SharedKeycloak.cs`, `Support/TestExecution.cs` y una clase nueva para el comando |
| Gateway | `appsettings.json`, `GatewayOptions.cs`, `Program.cs`; `RateLimitingTests.cs`, `RoutingTests.cs`, `LogPrivacyTests.cs`, `ConfigurationTests.cs` |
| Infraestructura | `infra/docker-compose.yml`, `infra/docker-compose.prod.yml`, `infra/.env.example`, `infra/env.prod.example`, `infra/keycloak.Dockerfile` y su `.dockerignore`, `infra/keycloak/apply-recovery.sh` (se borra; nunca se confirmó), `infra/levantar-local.ps1`, `infra/Caddyfile` |
| Tema | `web/idp-theme/src/login/` (`KcPage.tsx`, `Template.tsx`, `i18n.ts`, `pages/Login.tsx`, `pages/Info.tsx`, `pages/Error.tsx`, `pages/LoginResetPassword.tsx` nuevo, `pages/access.test.tsx`, `theme.css`), `web/idp-theme/src/email/` (nuevo), `web/idp-theme/src/emailTheme.test.ts` (nuevo) |
| E2e | `web/e2e/recuperacion.spec.ts` (nuevo), `web/e2e/keycloak.ts` |
| Documentación | `infra/PRODUCCION.md`, `infra/DESARROLLO-LOCAL.md`, `docs/referencia.md`, `README.md`, `AGENTS.md` |

`infra/keycloak/realm-cotorra.json`, `infra/deploy.sh`, `desktop/` y las páginas de acceso de `web/src/` no cambian.

## Riesgos y mitigación

| Riesgo | Mitigación |
|---|---|
| El buzón de una persona está comprometido o no es suyo | El segundo factor es obligatorio antes de cambiar nada (D-02, D-03) |
| Una versión nueva de Keycloak cambia el flujo o vuelve a escribir correos en los logs | Las e2e y la prueba de fuga se repiten al actualizar; lo dicen la guía y un comentario en el compose |
| Los pasos del flujo quedan sin orden fijo en PostgreSQL, y el segundo factor podría ir después de la contraseña | Prioridades explícitas que `--apply` y `--check` exigen; pruebas que las leen y comprobación a mano en PostgreSQL (T-07) |
| `run --no-deps` no funciona con la red de Keycloak | Funciona sin recrear Keycloak (T-07, Compose 5.8.1). En el VPS se comprueba la versión (T-15) |
| Se olvida el indicador de contraseña al activar | Con `SMTP_USER`, el comando falla sin tocar el realm. Sin `SMTP_USER` no avisa: la guía lo exporta siempre antes (T-13) |
| La cuenta temporal de administrador queda sin borrar | Comando de borrado en el mismo bloque, confirmación con «estado 401» y aviso de borrarla también si se interrumpe |
| Al pasar de Bash a C# se pierde alguna garantía ya revisada | T-07 lista los casos que debe conservar; el `supervisor` aprobó el resultado (T-09) |
| Un atacante con sesión abierta la conserva tras el cambio | Cierre en la entrada o en 5 min y comprobación de `auth_time` (RF-06) |
| Una entrada empezada con la contraseña antigua termina después del cambio | Exige el segundo factor. El comando baja la ventana de 30 a 10 min; hasta entonces rige la de 30. Asumido (D-23) |
| Se falsea el resultado de `update_password` justo después de un restablecimiento ajeno | Exige la contraseña antigua, el segundo factor y una sesión abierta, en 2 s. Asumido (D-23). Si se sospecha del segundo factor, se restablece también |
| Un refresh rota durante la revocación y sobrevive | Anterior a este plan. Tarea aparte (D-24) |
| 10 min no bastan para dar de alta el segundo factor | Se avisa a los usuarios; quien no llegue vuelve a empezar |
| El plazo de entrada, más corto que el enlace, deja inservibles los enlaces abiertos entre los minutos 10 y 15 | No ocurre: comprobado a los 615, 640, 862 y 870 s. Ocurriría si `accessCodeLifespanUserAction` superara al plazo de entrada, y `--check` lo detecta (D-28) |
| La primera pasada cierra las sesiones de todos | Con la fecha guardada nula solo se anota. A cambio, un restablecimiento anterior no cierra las sesiones ya abiertas: si fue sospechoso, `idp-admin revoke-all-sessions --yes` |
| Envío masivo a una víctima | Límite por IP con todos los métodos y tope diario del proveedor. Quedan unos 9 correos cada 15 min por IP, y más desde varias IP: sin límite por cuenta, riesgo residual |
| Varias personas tras la misma IP agotan el cupo | Caben 2 o 3 recuperaciones cada 15 min; después, 429 sin el diseño de la app hasta que pase la ventana |
| Deducir si una cuenta existe por el tiempo de respuesta | Misma respuesta siempre. Con el SMTP colgado tarda unos 10 s más si existe: asumido, sin relé local (D-22) |
| Un enlace anterior sin usar, o ya abierto al cambiar el correo, sigue valiendo | Caduca a los 15 min y pide el segundo factor. Asumido (D-22) |
| Quien controla el buzón bloquea la cuenta con cinco códigos erróneos | El bloqueo dura 15 min y no da acceso. Asumido (D-22) |
| El enlace o un correo acaban en logs | Keycloak sin trazas de excepción (D-21), filtro de `key` en Caddy, y prueba con fallos provocados en todos los logs |
| Sin trazas de excepción cuesta más diagnosticar Keycloak | Se conservan el mensaje y el código. Asumido (D-21) |
| El envío falla y nadie se entera | El aviso `KC-SERVICES0029` queda en el log; la guía dice cómo buscarlo |
| La contraseña SMTP cambia y Keycloak sigue con la anterior | `--force-recreate` en la guía y un correo de prueba después |
| La versión de Compose del VPS no admite `configs.content` | Se comprueba antes del primer despliegue con T-06 (T-15) |
| `bootstrap-admin` en el contenedor en marcha deja `/idp` en 404 | Contenedor aparte, con el comando probado y la advertencia en la guía |
| El proveedor reescribe los enlaces | Seguimiento desactivado y comprobado en un correo real |
| Error a mitad del comando en producción | Apaga antes de tocar el flujo, activa al final, es idempotente y tiene `--check` y `--off` |
| Recuperaciones durante la ventana de reversión | Activar después del 28-12-2026 (D-14) |
| Personas sin segundo factor sin ayuda propia | Mensaje claro y procedimiento de administrador en la guía |
| Correos en no deseado | SPF, DKIM y DMARC, y aviso en la página |

## Verificación

- API: `dotnet build api/SomosCotorra.slnx` y `dotnet test api/SomosCotorra.slnx` (necesita Docker).
- Gateway: `dotnet test api/tests/SomosCotorra.Gateway.Tests/SomosCotorra.Gateway.Tests.csproj`.
- Web y tema, desde `web/`: `npm run build`, `npm run lint` y `npm test`. El JAR, con `docker build -f infra/keycloak.Dockerfile .` desde la raíz.
- Comando de recuperación: contra un Keycloak limpio y otro ya configurado, con `--check`, `--off` y un fallo provocado; y a mano sobre PostgreSQL con los dos compose (T-07).
- Duración de la suite de la API, medida sin otra carga en el equipo.
- Compose de producción: `docker compose -f infra/docker-compose.prod.yml config` con y sin `SMTP_*`. Como `config` no detecta todos los fallos (Q8), también un arranque real sin `SMTP_*`. Su salida muestra los secretos: no se copia en informes.
- Logs: un SMTP que rechaza al destinatario repitiendo su dirección (Keycloak) y el gateway parado al abrir un enlace (Caddy).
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

1. Incremento 0: prueba de concepto y puerta. Hecho el 26-12-2026.
2. Incremento 1: cierre de sesiones en la API. Hecho el 26-12-2026; puede desplegarse antes que el resto.
3. Incremento 2: SMTP, realm, local y gateway. Hecho el 27-12-2026.
4. Incremento 3: páginas y correo. Hecho el 27-12-2026.
5. Incremento 4: e2e, documentación y revisión final.
6. Incremento 5: activación en producción, por el usuario.
