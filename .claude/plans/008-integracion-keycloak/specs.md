# Integración de Keycloak: especificaciones

Documentos relacionados: [intent.md](intent.md) · [plan.md](plan.md) · [tasks.md](tasks.md)

Cada requisito tiene un identificador, una descripción y criterios de aceptación comprobables, con la forma Dado/Cuando/Entonces donde aplica. Las rutas de la API son relativas a `api/src/SomosCotorra.Api/` y las de la web, a `web/`, salvo que se indique otra cosa. Los errores de la API usan ProblemDetails, como el resto. «Modo» es el valor de `Auth:Mode` (RF-06). Todo lo marcado «(PdC)» depende de un resultado de la prueba de concepto (RF-01).

## Requisitos funcionales

### RF-01 Prueba de concepto y puerta de decisión

Antes de escribir código definitivo de la API, una prueba de concepto local responde a estas preguntas y deja un informe en `.claude/plans/008-integracion-keycloak/poc.md`. El informe lleva versiones exactas, comandos ejecutados y resultados observados, sin secretos ni datos reales.

| Id | Pregunta |
|---|---|
| P1 | Qué versión 26.x de Keycloak y 11.x de Keycloakify son compatibles: el JAR carga y las páginas propias se pintan. Java y Maven no están instalados en el equipo, así que se construye en Docker o se instalan con aprobación del usuario |
| P2 | Si Keycloak en `/idp` del mismo origen funciona a través del proxy de Vite y del gateway, si el `iss` es el público y si el canal trasero interno (`http://keycloak:8080`) da token y JWKS (`KC_HOSTNAME_BACKCHANNEL_DYNAMIC`) |
| P3 | Qué CSP mínima necesitan las páginas del tema (¿`'unsafe-inline'` en `script-src` y en `style-src`?), con las fuentes autoalojadas empaquetadas en el JAR y el isotipo de `/images/` cargando sin violaciones |
| P4 | Si Keycloak acepta un hash de Identity v3 importado (PBKDF2-HMAC-SHA512 con 100 000 iteraciones, 16 bytes de sal y 32 de clave derivada, y la variante SHA-256): entra con la contraseña correcta, rechaza la errónea y vuelve a hashear con su algoritmo tras el login |
| P5 | Si `regexPattern` da los mismos resultados que `passwordPolicy.ts` con la tabla de vectores de RF-05 y si su mensaje de error se personaliza desde el tema |
| P6 | Si el atributo `displayName` del perfil declarativo aparece en el registro de Keycloakify y llega en el id_token |
| P7 | Si funcionan el registro con `prompt=create`, `kc_action=UPDATE_PASSWORD` con `kc_action_status` en el retorno, y `max_age=0` con `auth_time` en el id_token |
| P8 | Si la cookie de estado `Lax` y la de refresh `Strict` sobreviven a la cadena de redirecciones, y si la app de escritorio publicada entra sin salir de su ventana |
| P9 | Si la Admin API con cuenta de servicio permite crear un usuario con una credencial importada, actualizar el correo, cerrar una sesión por `sid`, cerrar todas las de un usuario y borrarlo |
| P10 | Cuánta RAM gasta en reposo y en el arranque, cuánto tarda en arrancar y si su imagen permite un healthcheck sin `curl` ni `wget` |
| P11 | Si la importación del realm sustituye variables de entorno y si `--import-realm` ignora un realm que ya existe |
| P12 | Si sin el listener `jboss-logging` los logs de Keycloak quedan sin correos |
| P13 | (MFA, T-54) Si en la versión fijada (26.8.2) TOTP, los códigos de recuperación y WebAuthn como segundo factor tienen soporte completo y no están en vista previa, y qué páginas `.ftl` usan (alta y uso de TOTP, códigos de recuperación, alta y uso de WebAuthn, selección de método) |
| P14 | (MFA, T-54) Si el flujo con nivel de autenticación 2 emite `acr` en el id_token, incluso tras `max_age=0`, o si hace falta un `amr`. El diseño final tiene un solo nivel 2, con la contraseña y el segundo factor juntos (RF-23) |
| P15 | (MFA, T-54) Si el QR del alta de TOTP funciona con `img-src 'self' data:` y nada más |
| P16 | (MFA, T-54) Si las passkeys como segundo factor funcionan en Chromium con el autenticador virtual, con el RP ID `localhost` |
| P17 | (MFA, T-55, manual) Si una passkey de Windows Hello se registra y se usa dentro de la app de escritorio (WebView2) con la política de permisos actual |

**Criterios de aceptación**

- `poc.md` responde a P1-P12 con «sí», «no» o «parcial», con la evidencia de cada uno.
- Si P4 sale «no», el informe lo marca como bloqueante y la sesión principal pregunta al usuario entre las alternativas (a) y (b) de D-13 antes del incremento 4.
- Si P3 exige algo más laxo que `'unsafe-inline'` en `script-src` (por ejemplo `'unsafe-eval'`), o P8 sale «no» para el escritorio, se consulta al usuario antes de seguir (D-01).
- El usuario da el visto bueno explícito para continuar (puerta de decisión).

### RF-02 Keycloak en la infraestructura

- La imagen `infra/keycloak.Dockerfile` (contexto: la raíz) construye el JAR del tema y lo optimiza con `kc.sh build` (`KC_DB=postgres`, `KC_HEALTH_ENABLED=true`, `KC_HTTP_RELATIVE_PATH=/idp`). Arranca con `start --optimized --import-realm`. Las imágenes base van fijadas por digest.
- Base de datos `keycloak` con el rol `keycloak` en el servicio `postgres` existente. La crea el servicio de un solo uso `keycloak-db-init`, idempotente y con la misma imagen de PostgreSQL, del que Keycloak depende con `service_completed_successfully`.
- Configuración solo por entorno. Las variables nuevas, con valores `changeme` o vacíos en `infra/.env.example` e `infra/env.prod.example`, son `KEYCLOAK_DB_PASSWORD`, `KEYCLOAK_ADMIN_BOOTSTRAP_PASSWORD`, `OIDC_CLIENT_SECRET`, `IDP_ADMIN_CLIENT_SECRET` y `AUTH_MODE`.
- `KC_HOSTNAME` = `<origen público>/idp`; `KC_HOSTNAME_ADMIN` = `http://127.0.0.1:8090/idp`; `KC_PROXY_HEADERS=xforwarded`; en producción, `KC_PROXY_TRUSTED_ADDRESSES` = IP del gateway (172.29.240.3).
- Producción: `mem_limit: 1g`, heap máximo de 768 MB, logs en JSON con la rotación común (`x-logging`), healthcheck del puerto de gestión y puerto `127.0.0.1:8090` publicado solo en loopback (túnel SSH).
- Gateway: el cluster `keycloak` y las rutas `/idp/realms/cotorra/{**}` y `/idp/resources/{**}` con transformaciones `X-Forwarded` como las demás. Cualquier otra ruta de `/idp` da 404.
- Caddy (producción): `/idp/*` va al gateway con su propia CSP (RNF-02). `/idp/admin*` y `/idp/realms/master*` dan 404. La CSP de la app solo se aplica fuera de `/idp`.
- Vite (desarrollo): proxy de `/idp` al mismo destino que `/api`.

**Criterios de aceptación**

- Dado `docker compose -f infra/docker-compose.yml up -d --build`, entonces `keycloak` queda sano y `http://localhost:5173/idp/realms/cotorra/.well-known/openid-configuration` responde 200 con `issuer` `http://localhost:5173/idp/realms/cotorra`.
- Dado un volumen de PostgreSQL ya existente, cuando arranca `keycloak-db-init` dos veces, entonces termina con éxito las dos y no toca la base `somoscotorra`.
- Dado el gateway, cuando se pide `/idp/admin/master/console/` o `/idp/realms/master/...`, entonces 404. Una prueba del gateway (`RoutingTests`) lo cubre.
- `docker compose -f infra/docker-compose.prod.yml config` no muestra ningún secreto literal, y `node .githooks/scan-leaks.mjs --all` sale limpio.

### RF-03 Realm `cotorra`

Archivo `infra/keycloak/realm-cotorra.json`, importado en el primer arranque, con los secretos como variables de entorno (PdC P11):

- Correo como nombre de usuario, login con correo, sin correos duplicados, sin verificación de correo, sin «He olvidado mi contraseña» ni «Recordarme», e internacionalización activa con `es` como idioma por defecto.
- **Registro cerrado** (`registrationAllowed: false`; decisión 18, D-05): las cuentas nuevas las crea la API (RF-29). Con el registro abierto se podían enumerar correos y pre-registrar el de un invitado (antigua A-01). Un realm ya importado con el registro abierto se cierra desde la consola por el túnel SSH (la Admin API da 403, P9) o se vuelve a importar.
- Política de contraseñas: `length(10) and maxLength(128) and regexPattern(<expresión ASCII de RF-05>)` (D-04).
- Detección de fuerza bruta: 5 fallos, 15 min de espera y sin bloqueo permanente (D-19).
- Sesión SSO: 30 min de inactividad y 10 h de máximo (D-09).
- Perfil de usuario declarativo: `email` obligatorio, `displayName` obligatorio de 1 a 32 caracteres y editable por el usuario solo en el registro. `firstName` y `lastName` no se usan.
- Cliente `cotorra-api`: confidencial, flujo estándar, PKCE S256 obligatorio, sin flujo implícito ni de contraseña directa, `redirectUris` = `<origen>/api/auth/oidc/callback`, `post.logout.redirect.uris` = `<origen>/login`, mappers de `display_name` y `sid` en el id_token, y `cotorra_user_id` (atributo de usuario) en el id_token.
- Cliente `cotorra-admin`: cuenta de servicio con solo `manage-users`, `view-users` y `query-users` de `realm-management`, sin flujo estándar.
- Sin listeners de eventos de log (D-20). El tema de login es el de Keycloakify. La consola de cuenta queda sin acceso: los clientes `account` y `account-console` están deshabilitados (con solo `account-console`, la ruta seguía dando 200; `poc.md`, «Otros hallazgos», 5).
- **Acciones requeridas:**
  - **habilitadas**: `UPDATE_PASSWORD`, `CONFIGURE_TOTP`, `webauthn-register` y `CONFIGURE_RECOVERY_AUTHN_CODES` (MFA, RF-23);
  - **deshabilitadas**: `webauthn-register-passwordless` (el inicio solo con passkey queda para más adelante, decisión 16), `UPDATE_PROFILE`, `UPDATE_EMAIL`, `VERIFY_EMAIL`, `delete_account`, `delete_credential` (quitar un factor lo hace la API, D-38) y cualquier otra.
  
  Hoy `?kc_action=` abre todas. `UPDATE_PROFILE` permitiría editar el nombre visible en Keycloak, en contra del perfil declarativo de este requisito.

**Criterios de aceptación**

- Dado el realm importado, entonces el formulario de registro pide correo, nombre visible, contraseña y repetición, y no muestra «He olvidado mi contraseña».
- Dados 5 intentos fallidos con el mismo correo, entonces el sexto, aun con la contraseña correcta, falla hasta pasados 15 min.
- Dado el cliente `cotorra-api`, cuando se pide un token por contraseña directa, entonces Keycloak lo rechaza.
- El JSON del realm no contiene ningún secreto literal.
- Dado un flujo con `kc_action=UPDATE_PROFILE`, `webauthn-register-passwordless`, `delete_credential` o `delete_account`, entonces Keycloak no muestra la acción.
- Dado un flujo con `kc_action=CONFIGURE_TOTP`, `webauthn-register` o `CONFIGURE_RECOVERY_AUTHN_CODES`, entonces Keycloak sí la muestra.

### RF-04 Tema de Keycloakify

- Vive en `web/idp-theme/`, con su configuración de Vite propia (`web/idp-theme/vite.config.ts`; Keycloakify 11 solo lee un `vite.config.*` en la raíz del proyecto, `poc.md`, «Otros hallazgos», 1), el código en `web/idp-theme/src/` y el script `npm run build:idp-theme`, que genera el JAR. Importa `Field`, `PasswordField`, `icons`, `passwordPolicy` y `styles.css` de `web/src/` **sin copiarlos**.
- Páginas propias:
  - `login`: correo y contraseña, con errores de Keycloak en el campo.
  - `register`: correo, nombre visible, `PasswordField` y «Repite la contraseña».
  - `login-update-password`: `PasswordField` como «Contraseña nueva» y «Repite la contraseña nueva».
  - `error` e `info`.
- Las demás páginas usan las de Keycloakify por defecto.
- Los nombres de campo son los que espera Keycloak (`username`, `password`, `password-confirm`, `email`, `user.attributes.displayName` o el que fije la PdC P6).
- La validación del cliente replica el sprint 007: al enviar, si la contraseña no cumple o la repetición no coincide, se muestran los errores en los campos y no se envía el formulario. La autoridad es Keycloak.
- Textos en español, con los mismos que el sprint 007: requisitos, `PASSWORD_POLICY_ERROR` y `PASSWORD_MISMATCH_ERROR`. El mensaje de `regexPattern` de Keycloak se sustituye por `PASSWORD_POLICY_ERROR` (PdC P5).
- No incluye el código de la SPA, no llama a la API y no usa recursos externos.
- El `Template` del tema usa `AuthLayout` (RF-22), también para las páginas por defecto de Keycloakify.
- La página `login` usa `PasswordInput` (ojo sin barra, D-28).
- El enlace «¿No tienes cuenta? Regístrate» de `login` apunta a `/register` de la app y no al registro de Keycloak (D-32). El enlace «¿Ya tienes cuenta? Inicia sesión» de `register` sigue dentro de Keycloak.

**Criterios de aceptación**

- Dado el registro, cuando se escribe una contraseña, entonces la barra, la etiqueta y la lista se actualizan igual que en la web del sprint 007 (mismo DOM y mismas clases; prueba de Vitest del componente de página).
- Dada una contraseña que no cumple o una repetición distinta, cuando se envía, entonces no se hace el POST (prueba de Vitest).
- Dado un error de Keycloak en `password`, entonces se muestra en el campo con `aria-describedby`.
- `git diff --stat` no tiene copias de `PasswordField.tsx` ni de `passwordPolicy.ts`: un `rg "PASSWORD_RULES =" web/` encuentra una sola definición.
- `npm run build`, `npm run lint` y `npm test` siguen en verde y cubren `web/idp-theme/`.
- Dado el login del tema, entonces «Regístrate» enlaza a `/register` (prueba de Vitest).
- Dada una página por defecto de Keycloakify (por ejemplo, `login-reset-otp` u otra que llegue), entonces se pinta dentro de `AuthLayout` y es legible (revisión visual en T-09).

### RF-05 Política de contraseñas coherente

- La expresión del realm es `^(?=[\s\S]*[A-Z])(?=[\s\S]*[a-z])(?=[\s\S]*[0-9])(?=[\s\S]*[^A-Za-z0-9])[\s\S]*$` (con `length` y `maxLength` aparte). Usa `[\s\S]` en lugar de `.` porque en Java `.` no casa con los terminadores de línea, como U+2028, que la web e Identity aceptan como símbolo: con `.*`, Keycloak rechazaría una contraseña que el indicador da por válida. La PdC P5 probó la variante con `.*` y no incluyó ese caso. Su semántica es la de `passwordPolicy.ts:5-11` y la de Identity: solo ASCII en mayúscula, minúscula y número, y «símbolo» cualquier otro carácter.
- Tabla de vectores en `web/src/components/passwordPolicy.vectors.json` (contraseñas ficticias evidentes, sin valores realistas), con el resultado esperado de cada una. La usan la prueba de Vitest de `passwordPolicy.ts` y la prueba real con Keycloak (RNF-07). Incluye como mínimo:
  - una válida solo ASCII;
  - una con «ñ» como único símbolo (válida);
  - una con «Ñ» como única mayúscula (no válida);
  - una con un dígito no ASCII como único número (no válida);
  - una de 9 caracteres;
  - una de 128;
  - una de 129;
  - una con espacio como símbolo;
  - una con U+2028 (separador de línea) como único símbolo (válida).

**Criterios de aceptación**

- Dada la tabla de vectores, entonces `meetsPasswordPolicy` y Keycloak (al fijar la contraseña por la Admin API en la prueba real) dan el mismo resultado en todos los casos.
- Dado el modo `local`, entonces Identity también da el mismo resultado (`PasswordPolicyTests` ampliado con la tabla).

### RF-06 Modos de autenticación

- `Auth:Mode` admite `local` (por defecto), `dual` y `oidc`. Se lee al arrancar y un valor desconocido impide arrancar.
- `GET /api/auth/options`, anónimo y con la política `auth`, devuelve `200 {"mode":"local"|"dual"|"oidc"}`.
- En `local` el esquema OIDC no se registra, la configuración de `Oidc` e `IdpAdmin` no se valida y `/api/auth/oidc/*` da 404.
- En `oidc`, `POST /api/auth/register`, `POST /api/auth/login` y `POST /api/auth/password` dan 404 con ProblemDetails. `PUT /api/me/email` y `POST /api/auth/delete-account` usan la reautenticación (RF-12) en lugar de la contraseña.
- En `dual` funcionan los endpoints de contraseña y los de OIDC.

| Endpoint | `local` | `dual` | `oidc` |
|---|---|---|---|
| `POST /api/auth/register`, `/login`, `/password` | sí | sí | 404 |
| `GET /api/auth/oidc/start`, `/callback` | 404 | sí | sí |
| `PUT /api/me/email`, `POST /api/auth/delete-account` | contraseña | contraseña | reautenticación |
| `POST /api/auth/refresh`, `/logout`, `/logout-all`, `GET /api/me` | sí | sí | sí |

**Criterios de aceptación**

- Dado cada modo, entonces la tabla se cumple (pruebas por modo con una `ApiFactory` configurada).
- Dado `Auth:Mode=otro`, entonces la API no arranca y el mensaje nombra la opción.
- Dado el cambio de `local` a `oidc` y un reinicio, entonces un refresh emitido antes del cambio sigue funcionando.

### RF-07 Inicio del flujo OIDC

`GET /api/auth/oidc/start`, anónimo y con la política `auth`, se abre por navegación de página completa. Parámetros:

| Parámetro | Valores | Regla |
|---|---|---|
| `returnTo` | ruta relativa | Empieza por `/` y no por `//` ni `/\`, con 512 caracteres como máximo. Si no, `/` |
| `intent` | `login` (por defecto) o `register` | Con el registro cerrado (RF-29), `register` ya no añade `prompt=create` y se trata como `login`. La web ya no lo usa |
| `invite` | código de 64 caracteres como máximo | Se comprueba sin consumirlo. Si no es válido, 302 a `/register?error=invite_invalid` |
| `purpose` | `reauth` | Exige una cookie de refresh con familia activa (si no, 302 a `/login?error=session`) y añade `max_age=0` |
| `action` | `update_password` | Igual que `reauth` en cuanto a la cookie, y añade `kc_action=UPDATE_PASSWORD` |

- Responde 302 al endpoint de autorización con `response_type=code`, `response_mode=query`, `scope=openid email profile`, `state`, `nonce`, PKCE S256 y `ui_locales=es`.
- El estado (destino, invitación, propósito, familia e instante de inicio) va protegido en la cookie de correlación (`SameSite=Lax`, HttpOnly, `Secure` según `Auth:CookieSecure`) y nunca en claro en la URL.

**Criterios de aceptación**

- Dado `returnTo=//example.com` o `returnTo=https://example.com`, entonces el destino final es `/` (sin redirección abierta).
- Dado un `invite` caducado, agotado o inexistente, entonces 302 a `/register?error=invite_invalid` y la invitación no se consume.
- Dado `purpose=reauth` sin cookie de refresh, entonces 302 a `/login?error=session`.
- La petición de autorización usa PKCE S256 y no lleva en claro el código de invitación ni la familia. Con PAR, que .NET 10 usa por defecto con Keycloak, la URL solo lleva `client_id` y `request_uri`, y `code_challenge_method=S256` va en la petición PAR. La prueba lo comprueba en el cuerpo de esa petición (o en la URL si PAR se desactiva). Mantener PAR es la recomendación, pendiente de que el usuario lo confirme (decisión abierta A-06 de [intent.md](intent.md)).
- El `redirect_uri` sale de la configuración (`Oidc:RedirectUri`, origen público más `/api/auth/oidc/callback`) y no del `Host` de la petición, que el gateway no reenvía (`poc.md`, «Otros hallazgos», 2).

### RF-08 Callback y sesión propia

`GET /api/auth/oidc/callback` (lo gestiona el manejador OIDC, con lógica propia en `OnTicketReceived`):

1. Valida el estado, el nonce, la firma del id_token con el JWKS, `iss`, `aud`, `exp` y el PKCE.
2. Busca el vínculo `AspNetUserLogins` (`keycloak`, `sub`).
3. Sin vínculo y con propósito `login` o `register`, aplica RF-09. Con `reauth` o `update_password`, el `sub` debe ser el del dueño de la familia; si no, 302 a `/login?error=oidc` sin cambiar nada.
4. Si el usuario tiene `DeletedAt` o `IdpDisabledAt`, 302 a `/login?error=account_unavailable`.
5. Sincroniza el correo local si cambió. Si choca con otro usuario local, no lo sincroniza y registra un aviso solo con IDs.
6. Según el propósito:
   - `login`/`register`: abre una familia nueva (`StartSessionAsync`, `AuthEndpoints.cs:160-166`) con el `sid` de Keycloak guardado y redirige a `returnTo`.
   - `reauth`: comprueba que `auth_time` es posterior al inicio menos 5 s, marca `ReauthenticatedAt` en la familia y redirige.
   - `update_password`: aplica RF-11.
7. Ante cualquier fallo remoto (`error=access_denied`, estado inválido o caducado, intercambio fallido), 302 a `/login?error=oidc`. El log solo lleva el tipo de error, nunca el código ni los tokens.

Los tokens de Keycloak (access, refresh e id_token) no se guardan ni llegan al navegador. Lo único que se guarda es el `sid`.

**Criterios de aceptación**

- Dado un usuario vinculado, cuando completa el flujo, entonces la respuesta trae la cookie `somoscotorra_refresh`, redirige a `returnTo` y `POST /api/auth/refresh` devuelve un access token con `sub` = `Guid` local y `sst` válido.
- Dado un id_token con otro `aud`, otro `iss`, un nonce distinto o firmado con otra clave, entonces no hay sesión y se redirige a `/login?error=oidc`.
- Dado un `state` reutilizado (segunda llamada con el mismo código), entonces no se abre una segunda sesión.
- Dado un correo distinto en el id_token, entonces `GET /api/me` devuelve el nuevo.
- Dado un usuario borrado o deshabilitado, entonces `/login?error=account_unavailable` y ninguna sesión nueva.

### RF-09 Alta del perfil local e invitaciones

Cuando el `sub` no tiene vínculo, dentro de una transacción con el bloqueo consultivo de registro (`AuthEndpoints.cs:25`, `:63`):

1. Se vuelve a buscar el vínculo. Si otra petición lo creó, se usa ese.
2. `firstUser` = no hay usuarios (`AuthEndpoints.cs:64`).
3. Si hay invitación en el estado, se consume (`InviteEndpoints.ConsumeAsync`, `AuthEndpoints.cs:69`).
4. Sin invitación válida y sin ser el primer usuario: 302 a `/login?error=invite_required`, sin perfil local.
5. Si existe un usuario local activo con ese correo, no se vincula: 302 a `/login?error=account_conflict` y aviso con IDs.
6. Se crea el `User` con un `Guid` nuevo, `DisplayName` del claim `display_name` (validado con `ValidationErrors.Name(…, 32)`; si no es válido, «Usuario»), el correo del id_token y `PasswordHash` nulo. Después se añade el vínculo y la membresía `Member` si hay invitación (`AuthEndpoints.cs:85-89`).
7. Tras el commit se ejecuta `AnnounceJoinAsync` (`AuthEndpoints.cs:91`) y se abre la sesión.

**Criterios de aceptación**

- Dado el primer usuario sin invitación, entonces se crea su perfil y entra.
- Dado un usuario nuevo sin invitación con otros usuarios existentes, entonces `/login?error=invite_required` y ni perfil ni vínculo.
- Dada una invitación de un uso, cuando dos callbacks simultáneos la usan con dos `sub` distintos, entonces solo uno crea perfil.
- Dados dos callbacks simultáneos del mismo `sub` nuevo, entonces hay un solo perfil y un solo vínculo.
- Dado un correo de Keycloak igual al de un usuario local sin vínculo, entonces `account_conflict` y ningún vínculo.
- Dado un nuevo miembro, entonces los demás reciben `MemberJoined`.

### RF-10 Cierre de sesión con Keycloak

- `POST /api/auth/logout`: revoca la familia como hoy (`AuthEndpoints.cs:143-150`). Si la familia tiene `IdpSessionId`, además pide a la Admin API que cierre esa sesión, con un tope de 3 s. Un fallo solo genera un aviso con IDs.
- `POST /api/auth/logout-all`: hace lo de hoy (`Account/AccountEndpoints.cs:136-149`) y además cierra todas las sesiones del usuario en Keycloak si tiene vínculo.

**Criterios de aceptación**

- Dada una sesión con `sid`, cuando se cierra, entonces el doble de la Admin API recibe el cierre de ese `sid` y el refresh falla.
- Dada la Admin API caída, cuando se cierra la sesión, entonces la respuesta es 204, el refresh falla y hay un aviso sin correo.
- Dado `logout-all`, entonces el doble recibe el cierre de todas las sesiones del usuario de Keycloak.

### RF-11 Cambio de contraseña con Keycloak

- En `oidc`, la web inicia `/api/auth/oidc/start?action=update_password&returnTo=/settings/account`. Keycloak puede pedir reautenticación (PdC P7) y muestra `login-update-password` con el tema de RF-04.
- En el callback (`update_password`), con `kc_action_status=success` y el usuario dueño de la familia:
  1. rota el `SecurityStamp`;
  2. revoca todas las familias salvo la actual;
  3. cierra en Keycloak las demás sesiones del usuario (todas menos el `sid` actual);
  4. desconecta SignalR;
  5. redirige a `returnTo` con `?password=changed`.
- Con `cancelled` o `error`, no cambia nada y redirige con `?password=cancelled` o `?password=error`.
- Un `kc_action_status` falso solo puede provocar más revocación: va en el sentido seguro.

**Criterios de aceptación**

- Dadas dos sesiones, cuando una completa el cambio, entonces el refresh de la otra falla, su JWT da 401 y la que cambió sigue activa tras refrescar.
- Dado `kc_action_status=cancelled`, entonces ninguna familia se revoca.
- Dado el callback con un `sub` que no es el dueño de la familia, entonces no se revoca nada y `/login?error=oidc`.

### RF-12 Reautenticación reciente

- La familia guarda `ReauthenticatedAt`, que se copia al rotar. `CreateAccessToken` añade el claim `rat` (segundos Unix) si `ReauthenticatedAt` está dentro de `Auth:ReauthMinutes` (5).
- En `oidc`, `PUT /api/me/email` y `POST /api/auth/delete-account` exigen `rat` posterior a ahora menos 5 min. Si no, responden **403** con la extensión `{"reauth": true}`. Nunca 401: el cliente lo tomaría por sesión caducada.
- Como la MFA es obligatoria (decisión 13), la reautenticación solo marca `ReauthenticatedAt` si el id_token trae `acr` de nivel 2 (RF-25). Así, borrar la cuenta, cambiar el correo y quitar un factor (RF-26) exigen contraseña y segundo factor recientes.

**Criterios de aceptación**

- Dado un access token sin `rat` o con uno de hace 6 min, entonces 403 con `reauth: true` y nada cambia.
- Dada una reautenticación correcta y un refresh, entonces el token nuevo lleva `rat` y la operación se permite.
- Dado `auth_time` anterior al inicio del flujo de reautenticación, entonces no se marca `ReauthenticatedAt`.

### RF-13 Cambio de correo

En `oidc`, `PUT /api/me/email` recibe `{email}`, con la misma validación de formato que hoy (`AccountEndpoints.cs:73-79`) y la reautenticación de RF-12. Orden:

1. Comprueba la unicidad local (409 genérico).
2. Actualiza el correo y el nombre de usuario en Keycloak con la Admin API. Un 409 de Keycloak da 409 genérico.
3. Actualiza la copia local.

Si el paso 3 falla tras el 2, la siguiente entrada sincroniza el correo (RF-08, paso 5). En `local` y `dual` el endpoint no cambia. Mantiene la política `account`.

**Criterios de aceptación**

- Dado un correo nuevo libre, entonces 200, `GET /api/me` lo devuelve y el doble de la Admin API recibió la actualización.
- Dado un correo ya usado en Keycloak, entonces 409 genérico y la copia local no cambia.
- El correo no aparece en ningún log (RNF-03).

### RF-14 Borrado de cuenta con baja en Keycloak

- En `oidc`, `POST /api/auth/delete-account` recibe `{confirmation}` y exige `ELIMINAR` y la reautenticación de RF-12. En `local` y `dual`, como hoy.
- Dentro de la transacción actual (`AccountEndpoints.cs:173-224`), si hay vínculo, también:
  - borra la fila de `AspNetUserLogins`;
  - inserta en la outbox `IdpUserDeletions` (`KeycloakUserId`, `EnqueuedAt`, `Attempts`, `NextAttemptAt`).
- Tras el commit se intenta la baja en el acto. Un servicio en segundo plano reintenta con espera creciente. Un 404 de Keycloak cuenta como hecho. Pasados 7 días deja de reintentar y registra un aviso con el ID.
- La anonimización, el bloqueo por Owner (409), los eventos y la limpieza de voz no cambian.

**Criterios de aceptación**

- Dado un borrado correcto, entonces la fila queda anonimizada como hoy, el vínculo desaparece y el doble de la Admin API recibe el borrado del usuario de Keycloak.
- Dada la Admin API caída, entonces la petición da 204, la fila de la outbox queda pendiente y se completa cuando la Admin API vuelve.
- Dado un Owner, entonces 409 y nada se encola.
- Dado el mismo correo y una invitación válida tras la baja en Keycloak, entonces se puede volver a registrar y obtiene un `Guid` nuevo.

### RF-15 Reconciliación con Keycloak

Un servicio periódico (`Oidc:ReconcileMinutes` = 5), activo en `dual` y `oidc`, lista los usuarios de Keycloak (resumidos y paginados) y los compara con los vínculos:

- **Vínculo cuyo usuario de Keycloak no existe o está deshabilitado:** pone `User.IdpDisabledAt`, rota el stamp, revoca las familias y desconecta SignalR. Lo hace una sola vez: si ya estaba marcado, no repite.
- **Usuario reactivado:** limpia `IdpDisabledAt`.
- **Usuarios de Keycloak sin vínculo y con más de `Oidc:OrphanGraceHours` (24):** cuenta y registra sus IDs de Keycloak y, si `Oidc:DeleteOrphans=true`, los borra. El valor por defecto del código es `false` (desarrollo local), y la configuración de producción lo fija a `true` (decisión 20). Con el registro cerrado (RF-29), los huérfanos solo nacen de un alta fallida a medias, y borrarlos deja al invitado volver a registrarse con su invitación sin gastar.
- **Salvaguarda:** si el listado falla, llega vacío o faltan más del `Oidc:MaxMissingRatio` (10 %) de los vínculos, no actúa y registra un aviso.
- `RotateAsync` (`Auth/TokenService.cs:74-105`) y `SessionValidator` (`Auth/SessionValidator.cs:16-31`) rechazan a usuarios con `IdpDisabledAt`.

**Criterios de aceptación**

- Dado un usuario deshabilitado en el doble de Keycloak, cuando corre la reconciliación, entonces su refresh falla, su JWT da 401 y su hub se cierra.
- Dado un listado vacío o con el 50 % de los vínculos ausentes, entonces nadie pierde la sesión.
- Dado `DeleteOrphans=false`, entonces ningún usuario de Keycloak se borra.
- Dado `DeleteOrphans=true` y un usuario de Keycloak sin vínculo con más de 24 h, entonces se borra, siempre que la salvaguarda no se active.

### RF-16 Migración de cuentas

Subcomando `idp-migrate` del ejecutable de la API, que se ejecuta con `docker compose run --rm api idp-migrate …`, usa la misma configuración y no levanta el servidor web.

- **Lectura:** usuarios con `DeletedAt` nulo.
- **Análisis del hash Identity v3** (byte 0 = `0x01`; PRF, iteraciones y longitud de sal en uint32 big-endian; sal; clave derivada). El PRF se traduce así: 0 → `pbkdf2`, 1 → `pbkdf2-sha256`, 2 → `pbkdf2-sha512`. Un formato v2 (`0x00`), un hash nulo o uno corrupto se marca como «requiere alternativa», con el ID y el motivo.
- **Por usuario** (idempotente):
  - con vínculo, no crea nada;
  - si no, busca en Keycloak por el atributo `cotorra_user_id`; si existe, vincula;
  - si no, busca por correo; si hay alguien sin ese atributo, es un **conflicto** que se notifica y se omite;
  - si no hay nadie, crea el usuario (correo, `emailVerified=true`, atributos `cotorra_user_id` y `displayName`, credencial importada) y añade el vínculo;
  - si Keycloak rechaza el correo (sospecha sin verificar: su validación puede ser más estricta que la de la API, que usa `MailAddress` en `AuthEndpoints.cs:50`), el usuario pasa a «requiere alternativa» con el motivo «correo rechazado». `--dry-run` lo detecta antes de escribir nada, validando cada correo con las mismas reglas que Keycloak o con una consulta de solo lectura.
- **Opciones:**
  - `--dry-run`: no escribe nada.
  - `--sync`: con vínculo, sobrescribe en Keycloak la credencial, el correo y `displayName` con los locales. Se niega a correr si `Auth:Mode=oidc`.
  - `--verify`: comprueba que cada usuario activo tiene un vínculo, que su usuario de Keycloak existe, está habilitado y tiene credencial de contraseña, y que nadie queda en «requiere alternativa». Informa además, solo con totales e IDs, de cuántos tienen segundo factor (D-42). No falla por la falta de MFA: las cuentas migradas la dan de alta en su primera entrada.
  - `--registration on|off`: activa o desactiva el registro del realm. Con el registro cerrado siempre (decisión 18) ya no tiene uso y sale con 2 por el 403 de la Admin API; se retira (P-04, aprobada por la decisión 19; T-69).
- **Salida:** totales (creados, vinculados, sincronizados, conflictos y «requiere alternativa») y una lista **solo de IDs**. El código de salida es distinto de 0 si hay fallos, o si `--verify` encuentra huecos.

**Criterios de aceptación**

- Dado un hash generado por `PasswordHasher<User>` (SHA-512) y otro construido con SHA-256, entonces el análisis da el algoritmo, las iteraciones, la sal y la clave correctos (prueba unitaria).
- Dado un Keycloak real (Testcontainers), cuando se importa un usuario, entonces el login directo en el realm de prueba entra con la contraseña original y falla con otra (PdC P4 convertida en prueba).
- Dado `idp-migrate` dos veces seguidas, entonces la segunda no crea nada y no cambia ningún vínculo.
- Dado un usuario borrado (anonimizado), entonces no se migra.
- Dado `--verify` con un usuario sin vínculo, entonces el código de salida es distinto de 0 y el ID aparece en la salida.
- Ni la salida ni los logs contienen correos ni hashes.
- Dado un usuario local con un correo que Keycloak rechaza, cuando se ejecuta `--dry-run`, entonces aparece su ID en «requiere alternativa» y no se ha escrito nada en Keycloak.

### RF-17 Web: entrada, registro e invitación

En `oidc`, según `GET /api/auth/options`, que se pide al cargar. Si falla, se reintenta una vez y después se muestra un error con botón de reintento.

- Todas estas pantallas usan `AuthLayout` (RF-22).
- `/login`: el botón «Entrar», sin redirección automática a Keycloak (D-31, decisión 10 del usuario), que navega a `/api/auth/oidc/start?returnTo=<from>`, y el mensaje del `?error=` si lo hay. El titular es el de D-29.
- `/login?error=invite_required`: además del texto, enlaza a `/register` para introducir el código.
- `/register`: formulario completo de RF-29 (código de invitación, correo, nombre visible, contraseña con indicador y repetición). Al crear la cuenta, navega a `start?returnTo=…` para la primera entrada con MFA. Sustituye al formulario que solo pedía el código y seguía al registro de Keycloak.
- `/invite/:code` sin sesión: «Crear cuenta» (el formulario de RF-29 con el código relleno) y «Ya tengo cuenta» (`intent=login&returnTo=/invite/<code>`). Con sesión, igual que hoy (`pages/AuthPages.tsx:144-156`).
- Textos de `?error=`: `invite_required`, `invite_invalid`, `account_conflict`, `account_unavailable`, `oidc` y `session`, con un texto genérico para los demás.
- En `local` y `dual` las páginas no cambian (`pages/AuthPages.tsx:34-123`).
- Tras el callback, la SPA restaura la sesión con el refresh de siempre (`api/session.ts:120-127`): `session.ts` no cambia.

**Criterios de aceptación**

- Dado `mode=oidc`, entonces `/login` no tiene campos de contraseña y «Entrar» navega a la URL de inicio con `returnTo` codificado.
- Dado `mode=oidc` y `/login` sin interacción, entonces la página no navega sola a Keycloak.
- Dado `?error=invite_required`, entonces se muestra el texto con `role="alert"`.
- Dado `mode=local`, entonces las pruebas existentes de `AuthPages.test.tsx` pasan sin cambios.

### RF-18 Web: configuración de usuario

En `oidc`:

- **Mi cuenta, contraseña:** el formulario (`account/AccountSection.tsx:164-204`) se sustituye por el botón «Cambiar contraseña», que navega a `start?action=update_password&returnTo=/settings/account`. Al volver se muestra el resultado de `?password=` y el parámetro se limpia.
- **Mi cuenta, correo:** el campo de contraseña (`AccountSection.tsx:156`) desaparece. Si el access token no tiene un `rat` vigente (decodificado como `tokenExpiry`, `api/session.ts:87-97`), se muestra «Confirmar identidad» (`start?purpose=reauth&returnTo=/settings/account`). Un 403 con `reauth` vuelve a mostrarlo.
- **Zona de peligro:** sin contraseña (`account/DangerZoneSection.tsx:80-81`). Se pide `ELIMINAR` y la reautenticación vigente con el mismo patrón.
- **Sesiones:** no cambia.
- **Seguridad:** sección nueva para la MFA (RF-26).
- En `local` y `dual` no cambia nada.
- No se guarda en el navegador ningún dato personal para completar la operación tras volver.

**Criterios de aceptación**

- Dado `mode=oidc` sin `rat`, entonces el formulario de correo y el botón de borrar muestran «Confirmar identidad» y no envían nada.
- Dado un 403 con `reauth`, entonces no se cierra la sesión.
- Dado `?password=changed`, entonces se anuncia el éxito y la URL queda limpia.

### RF-19 Copias y restauración con la base de Keycloak

- `infra/backup.sh` vuelca también la base `keycloak` en `keycloak.dump`, con la misma validación (`pg_restore --list`) que la de la app (`backup.sh:38-44`).
- `infra/restore.sh` la restaura con el mismo patrón de base temporal e intercambio (`restore.sh:108-137`), con Keycloak parado durante el intercambio. Una copia sin `keycloak.dump` (anterior a este plan) se restaura con un aviso y sin tocar la base `keycloak`.

**Criterios de aceptación**

- Dada una copia nueva, entonces contiene `postgres.dump` y `keycloak.dump`, y ambos son legibles.
- Dada una restauración, entonces la API y Keycloak vuelven a estar sanos y un usuario migrado entra.
- Dada una copia antigua, entonces se restaura la app y Keycloak queda intacto.

### RF-20 Transición y reversión en producción

`infra/PRODUCCION.md` documenta un procedimiento paso a paso:

1. Desplegar la versión con Keycloak en `AUTH_MODE=local`.
0. Antes de empezar:
   - NTP activo en el VPS (RNF-13);
   - MFA del administrador de Keycloak configurada (D-40);
   - prueba manual del escritorio hecha y anotada (RF-30, T-55 y T-71): si la entrada sale de la ventana, no se hace el corte;
   - acceso a la consola de Keycloak solo por túnel SSH (`ssh -L 8090:127.0.0.1:8090 <vps>`), sin publicarla (decisión 18, D-03);
   - aviso a los usuarios: el día del cambio se cerrarán todas las sesiones y tendrán que volver a entrar con su contraseña y dar de alta una app de autenticación, y deberán guardar sus códigos de recuperación.
1. Desplegar la versión con Keycloak en `AUTH_MODE=local`.
2. Pasar a `dual` **como máximo 24 h** (D-14, confirmada por la decisión 18), ejecutar `idp-migrate --dry-run`, la migración real y `--verify`, y probar el inicio de sesión OIDC (con alta de TOTP) con una cuenta de prueba y con la del administrador. En `dual` se entra sin segundo factor por la vía local: si no se completa a tiempo, se vuelve a `local` y se repite otro día.
3. Ventana de corte:
   1. copia de seguridad;
   2. `idp-migrate --sync` y `--verify` con 0 huecos;
   3. `AUTH_MODE=oidc`;
   4. (sin paso de registro: el realm lo tiene cerrado siempre, decisión 18);
   5. **`idp-admin revoke-all-sessions --yes`** (decisión 14, T-64): rota todos los stamps y revoca todos los refresh, para que nadie siga dentro sin MFA;
   6. `up -d api`: el reinicio cierra además todas las conexiones de SignalR;
   7. comprobar que no queda ninguna familia de refresh activa anterior al corte.
4. Vigilar los errores de entrada (incluido `mfa_required`) y la reconciliación.
5. **Reversión** (solo dentro de la ventana de 7 días de D-14, confirmada por la decisión 18): `AUTH_MODE=local` y `up -d api`. **Supone entrar sin MFA**, así que es una decisión explícita del usuario y no un paso rutinario. Los usuarios que cambiaron su contraseña en Keycloak o se registraron después del corte se listan por ID con `idp-migrate --report-local-gaps` y se atienden a mano.
6. Los usuarios en «requiere alternativa» se resuelven antes del corte con la alternativa que elija el usuario (D-13).

**Criterios de aceptación**

- Un ensayo completo en local con una base sembrada con usuarios ficticios:
  - todos entran tras el corte con su contraseña anterior y un segundo factor dado de alta en esa entrada;
  - **ninguna sesión abierta antes del corte sigue viva**: el refresh falla, el JWT da 401 y el hub se cierra;
  - la reversión deja a todos entrar con su contraseña local.
- La guía no contiene secretos ni datos reales.

### RF-21 Retirada del modo local (condicionada)

Solo con la aprobación expresa del usuario y pasada la ventana de reversión (D-14, 7 días propuestos):

- una migración pone `PasswordHash` a nulo;
- se eliminan el modo `local`, los endpoints de contraseña, `CurrentPassword` y las pruebas que dependen de ellos.

**Criterios de aceptación**

- Hay una aprobación del usuario registrada en `tasks.md` antes de empezar.
- Ninguna columna `PasswordHash` tiene valor tras la migración, y las suites siguen en verde.

### RF-22 Rediseño de las pantallas de acceso

Diseño de referencia: `design/Cotorra Login UI redesign/Cotorra Login.dc.html` (solo la pantalla de entrada). Inventario y decisión de cada elemento:

| Elemento del diseño | Hoy | Decisión |
|---|---|---|
| Dos columnas (`auto-fit`, `minmax(min(100%,440px),1fr)`): formulario y panel | Tarjeta centrada (`AuthShell`, `web/src/pages/AuthPages.tsx:13-24`; `.auth-page`/`.auth-card`, `web/src/styles.css:182-187`) | Se adopta con `AuthLayout` (D-23) |
| Logo de 36 px y «Cotorra» en lima, arriba a la izquierda | Logo de 48 px y `h1` «Cotorra» | Se adopta con el isotipo de 128 px (D-33) |
| Titular grande y subtítulo | `h2` con el nombre de la pantalla | Se adopta por pantalla (D-29) |
| Correo con marcador de ejemplo (dominio real `correo.com`) | `Field` sin marcador | Se adopta el aspecto del campo, sin marcador (D-24) |
| Contraseña con el botón de texto «Mostrar»/«Ocultar» | Sin botón en el login | Ojo del sprint 007, también en el login (D-28) |
| «¿La olvidaste?» | No existe | **Se omite** (D-24; pregunta abierta) |
| Error bajo los campos | `Alert` y errores por campo | Se mantienen `Field` y `Alert`, con el aspecto del diseño |
| Botón «Entrar» con «Entrando…» | «Entrar», desactivado mientras envía | Se adopta el texto de carga |
| «¿No tienes cuenta? Regístrate» | Existe (`AuthPages.tsx:68-70`) | Se mantiene; en el tema apunta a la app (D-32) |
| Pie «© 2026 Cotorra · Privacidad · Términos» | No existe | Solo «© <año> Cotorra»; enlaces omitidos (D-24) |
| Panel lima «Habla, escribe, quédate.» con sala de voz y canal ficticios animados (cronómetro, etiqueta «VOZ», avatares de colores, «Tú») | No existe | Se adopta animado con CSS, pero imitando las vistas reales de voz y chat: sin cronómetro ni «VOZ», «Dani (tú)», avatares en `--avatar` y compositor inerte (D-25, decisión 8 del usuario; aceptado en `fa788d0`) |
| Instrument Sans y JetBrains Mono 500 desde Google Fonts | Bricolage Grotesque y JetBrains Mono 400/600 autoalojadas | Instrument Sans **autoalojada** con la dependencia npm `@fontsource-variable/instrument-sans` 5.3.1 (400, 500 y 600), solo en las pantallas de acceso; JetBrains Mono con 400/600 (D-26, decisión 7 del usuario) |
| Estilos en línea, `style-focus` y `style-hover` | Clases en `styles.css` | Clases y tokens (D-27, RNF-11) |
| Validación del prototipo («al menos 6 caracteres») | Política del sprint 007 | Se descarta (D-24) |

Pantallas que usan `AuthLayout`:

- **App:** `/login`, `/register` e `/invite/:code` en todos los modos, incluidos los mensajes de `?error=` y el error de invitación (`AuthPages.tsx:160-167`).
- **Tema:** `login`, `register`, `login-update-password`, `error`, `info` y las páginas por defecto.

En el registro y en el cambio de contraseña, la columna del formulario lleva los campos del sprint 007 (D-30): `PasswordField` con barra y lista, y la repetición. El diseño no los muestra.

**Criterios de aceptación**

- Dadas las pantallas citadas, entonces se pintan con `AuthLayout`, el titular de D-29 y el pie sin enlaces. En el DOM no hay «¿La olvidaste?», «Privacidad» ni «Términos» (Vitest).
- Dado el registro, entonces sigue teniendo repetición, ojo, barra y lista con el mismo DOM que el sprint 007 (las pruebas existentes de `AuthPages.test.tsx` y `PasswordField` pasan, con los ajustes de etiqueta estrictamente necesarios).
- Dado el login, entonces el campo «Contraseña» tiene el botón «Mostrar contraseña» con `aria-pressed` y no tiene barra ni lista.
- Dado el panel decorativo, entonces es `aria-hidden="true"`, no tiene elementos enfocables y no usa `setInterval`. Muestra la sala «Sala de estar» con cuatro participantes ficticios (incluido «Dani (tú)») y el canal `#planes-del-finde` con dos mensajes y un compositor inerte. No tiene cronómetro ni etiqueta «VOZ».
- Las e2e afectadas por el titular y por el botón del ojo (`web/e2e/sesion.spec.ts:65`, `:71`, `:75`, `:83`, `:91`) se ajustan (`exact: true` en «Contraseña») y pasan.

### RF-23 MFA en el realm

Depende de P13-P16 (T-54).

- **Factores** (D-35):
  - OTP de tipo TOTP: SHA-1, 6 dígitos, periodo de 30 s y ventana de ±1;
  - WebAuthn como segundo factor: RP ID según D-36, verificación del usuario «preferida» y nombre del RP «Cotorra»;
  - códigos de recuperación: 12, de un solo uso.
- **Flujo del navegador** (el real de `infra/keycloak/realm-cotorra.json`, aprobado en la segunda revisión del incremento 1):
  - `cotorra browser` es la cookie de SSO **o** `cotorra forms`;
  - `cotorra forms` tiene un **único** subflujo condicional de nivel 2 (`cotorra level 2`). Dentro van **juntos** la contraseña (`auth-username-password-form`), el segundo factor (`cotorra second factor`: TOTP, passkey o código de recuperación, a elegir si tiene varios) y el alta de TOTP para quien no tiene factor (`cotorra second factor setup`);
  - no hay nivel 1 independiente;
  - el cliente `cotorra-api` tiene `default.acr.values` y `minimum.acr.value` a `2`;
  - el registro (`cotorra registration`) añade también el subflujo de nivel 2 con el alta de TOTP;
  - el flujo de concesión directa (`cotorra direct grant`) deniega siempre (`deny-access-authenticator`);
  - en el realm `cotorra`, `admin-cli` y `security-admin-console` están deshabilitados, como `account` y `account-console`.
- **Por qué un solo nivel y no dos** (no volver a los dos niveles): con la contraseña en el nivel 1 y el segundo factor en el nivel 2, una sesión de Keycloak de nivel 1 bastaba para acciones como `UPDATE_PASSWORD`, así que **se podía cambiar la contraseña sin segundo factor**. Con la contraseña y el segundo factor en el mismo subflujo, toda sesión de Keycloak ha pasado por ambos.
- **Avisos:**
  - un realm `cotorra` **ya importado** con la versión anterior del JSON sigue con el flujo de dos niveles, porque la reimportación se ignora (P11). Hay que **borrar el realm** (o recrear el volumen en local) para que se importe el flujo corregido;
  - la MFA depende de que todo pase por este flujo. Un cliente con un flujo propio (sustitución de flujo por cliente) o un flujo que no incluya `cotorra level 2` quedaría fuera de la MFA. Ningún cliente del realm debe tener `authenticationFlowBindingOverrides`, y cualquier cliente nuevo debe revisarse con este criterio.
  - La MFA es obligatoria para todos (decisión 13): quien no tenga segundo factor debe dar de alta TOTP en la entrada y recibe sus códigos de recuperación. No hay flujo opcional.
- La detección de fuerza bruta (RF-03) cuenta también los fallos del segundo factor.
- **Realm `master`:** sus administradores tienen TOTP obligatorio (D-40). Se configura a mano por la consola con túnel SSH y queda documentado; no entra en la importación del realm `cotorra`.

**Criterios de aceptación**

- Dado un usuario sin factor, cuando entra, entonces Keycloak le pide el alta de TOTP y le muestra los códigos de recuperación antes de volver a la app.
- Dado un usuario con TOTP, cuando entra con un código erróneo, entonces no entra, y con 5 fallos queda bloqueado como en RF-03.
- Dado un código de recuperación ya usado, entonces se rechaza.
- Dado un usuario con passkey y TOTP, entonces puede elegir cualquiera de los dos.

### RF-24 Pantallas de MFA en el tema

- Páginas propias sobre `AuthLayout`, con los nombres de `.ftl` que confirme P13:
  - alta de TOTP: QR, clave para introducirla a mano, código y nombre del dispositivo;
  - código TOTP;
  - alta y uso de passkey;
  - error de WebAuthn;
  - selección de método;
  - generación y uso de códigos de recuperación.
- En la generación de códigos se pueden copiar, descargar o imprimir, sin recursos externos, y hay que confirmar que se han guardado.
- Textos en español, campo de código con `autocomplete="one-time-code"` e `inputmode="numeric"`, y los errores en el campo.
- Si la app de escritorio no admite passkeys (T-55), la página de alta de passkey indica que se puede usar el navegador o TOTP.

**Criterios de aceptación**

- Pruebas de Vitest de cada página con un `kcContext` simulado: nombres accesibles, errores y foco.
- El QR se ve con la CSP de RNF-02 sin violaciones (P15).
- `rg "PASSWORD_RULES ="` sigue encontrando una sola definición. Las páginas de MFA no copian componentes de `web/src/`.

### RF-25 La API verifica el segundo factor

- En `oidc`, el callback (RF-08) exige **siempre** que el id_token traiga `acr` de nivel 2 (o la señal equivalente que fije P14). Esto vale para el inicio de sesión, el registro, `reauth`, `update_password` y las acciones de RF-26. No hay opción para desactivarlo (decisión 13).
- Si no la trae, se redirige a `/login?error=mfa_required`, sin sesión ni cambios, y el log lleva solo el ID.
- La API pide siempre `acr_values` (o `claims`) con el nivel 2, para que Keycloak no conceda un nivel inferior.

**Criterios de aceptación**

- Dado un id_token sin `acr` de nivel 2 (`FakeOidcProvider`), entonces no hay cookie de refresh y la redirección es a `/login?error=mfa_required`.
- Dado `acr` de nivel 2, entonces la sesión se abre como en RF-08.
- Dada una reautenticación sin nivel 2, entonces no se marca `ReauthenticatedAt`.

### RF-26 Gestión de la MFA desde la configuración de usuario

Sección «Seguridad» (`/settings/security`), solo en `oidc` (D-38):

- `GET /api/me/mfa` devuelve `{methods:[{id, type: "totp"|"passkey"|"recovery-codes", label, createdAt, remaining?}]}`, leído por la Admin API. Nunca devuelve secretos.
- Añadir TOTP, añadir passkey y regenerar los códigos navegan a `/api/auth/oidc/start?action=configure_totp|webauthn_register|recovery_codes&returnTo=/settings/security`, que se traducen a `kc_action`. El callback trata cada una como `update_password` en cuanto a dueño y familia, sin revocar sesiones.
- `DELETE /api/me/mfa/{credentialId}`:
  - exige la reautenticación reciente (RF-12) y la política `account`;
  - comprueba que la credencial es del usuario;
  - no deja quitar el último segundo factor (409), porque la MFA es obligatoria;
  - al terminar, rota el stamp y revoca las demás sesiones.
- En la app de escritorio, el botón de passkey solo aparece si T-55 la verificó (D-43).

**Criterios de aceptación**

- Dado un único segundo factor (TOTP o passkey; los códigos de recuperación no cuentan), cuando se intenta quitarlo, entonces 409.
- Dada una credencial de otro usuario, entonces 404.
- Sin reautenticación reciente, entonces 403 con `reauth: true`.
- La respuesta de `GET /api/me/mfa` no contiene campos de secreto (prueba sobre el JSON).
- Vitest: la sección muestra los métodos, los botones navegan a la URL correcta y no aparece en `local` ni en `dual`.

### RF-27 Pérdida del dispositivo y administración

Subcomandos del ejecutable de la API (como `idp-migrate`, RF-16):

- `idp-admin mfa-reset <userId>`: borra por la Admin API las credenciales de segundo factor del usuario (TOTP, WebAuthn y códigos), revoca los refresh, rota el stamp y **cierra las sesiones de SSO del usuario en Keycloak** (con una sesión de SSO viva con `acr` 2 no se le pediría dar de alta otro factor; si solo falla este cierre, sale con 1 y lo avisa). Sus conexiones del hub caen en la siguiente reconciliación de stamps, porque el subcomando es un proceso aparte. En la siguiente entrada, Keycloak pide dar de alta TOTP. La salida y los logs solo llevan IDs.
- `idp-admin revoke-all-sessions`: rota los stamps y revoca los refresh de todos los usuarios. Las conexiones de SignalR caen con el reinicio de la API que le sigue en el corte o, si la API sigue en marcha, en la siguiente reconciliación de stamps. Es un paso **obligatorio** del corte (decisión 14, RF-20, T-64). Pide confirmación con `--yes`.
- `infra/PRODUCCION.md` documenta la verificación de identidad fuera de banda antes de un restablecimiento y recuerda a los usuarios que guarden los códigos de recuperación. No hay recuperación por correo (sin SMTP).

**Criterios de aceptación**

- Dado `mfa-reset` de un usuario con TOTP y passkey, entonces el doble de la Admin API recibe el borrado de ambas credenciales, el refresh del usuario falla y su JWT da 401.
- Dado `revoke-all-sessions` sin `--yes`, entonces no cambia nada.
- Dado `revoke-all-sessions --yes` con varios usuarios con sesión, entonces todos los refresh fallan, todos los JWT previos dan 401 y una segunda ejecución no falla (idempotente).
- Ni la salida ni los logs contienen correos.

### RF-28 Passkeys en la app de escritorio (puerta manual)

- T-55 es una prueba manual que hace **el usuario**: los agentes no interactúan con su equipo ni con Windows Hello. Con una compilación de desarrollo del escritorio contra el entorno local:
  - registrar una passkey de Windows Hello;
  - entrar con ella como segundo factor;
  - anotar si `webview_policy.rs:32-42` (que deniega los permisos que no sean el micrófono) interviene.
- **Si pasa**, se ofrecen passkeys también en el escritorio.
- **Si no**, en el escritorio la sección «Seguridad» no ofrece añadir passkeys y explica que se pueden añadir desde el navegador. Una passkey de plataforma creada en el navegador del mismo equipo podría servir en el escritorio; esto también está sin verificar y se anota en la misma prueba.
- Cambiar la política del webview, si hiciera falta, exige publicar una versión nueva del escritorio y queda fuera de este plan salvo que el usuario lo pida.
- **No bloquea TOTP** ni los demás incrementos.

**Criterios de aceptación**

- El resultado de la prueba (pasa, falla o parcial) queda anotado en `tasks.md` con la versión de WebView2 y de Windows, y la sección «Seguridad» se comporta en consecuencia.
- Los pasos concretos están en RF-30.

### RF-29 Registro cerrado: la API crea la cuenta (incremento 5B)

Decisiones 18 y 19 del usuario: alternativa A de D-46, con `login_hint` (P-02), la invitación gastada al crear la cuenta (P-03) y la retirada de `idp-migrate --registration` (P-04).

- **Realm:** `registrationAllowed: false`. Keycloak no muestra «Regístrate» ni sirve su página de registro. `GET /idp/realms/cotorra/protocol/openid-connect/registrations` no permite crear cuentas.
- **Endpoint:** `POST /api/auth/oidc/register`, anónimo, con la política `auth`. Solo existe en `oidc`; en `local` y `dual` da 404, y en `dual` el registro sigue siendo el local, cuyas cuentas migra `idp-migrate` en el corte. Cuerpo: `{inviteCode, email, displayName, password}`. Orden:
  1. **Validación sin llamadas externas:** correo (≤ 256, `MailAddress` y las reglas de Keycloak de `KeycloakEmailRules`), nombre (`ValidationErrors.Name(…, 32)`) y contraseña con la política del sprint 007 (10 a 128, mayúscula, minúscula, número y símbolo, con la misma semántica que el realm, RF-05). Si falla, 400 por campo.
  2. **Transacción con el bloqueo consultivo del registro** (`AuthEndpoints.RegistrationLockKey`). Se calcula el primer usuario y se **consume la invitación** (`InviteEndpoints.ConsumeAsync`). Sin invitación válida y sin ser el primer usuario: **403 genérico, sin mirar el correo**, el mismo que el registro de hoy (`AuthEndpoints.cs:71-72`).
  3. **Correo duplicado en local:** 409 genérico («No se pudo completar el registro con esos datos.»). La transacción se revierte y la invitación no se gasta.
  4. **Perfil local** sin `PasswordHash` (`UserManager.CreateAsync(user)`) y membresía si hay invitación.
  5. **Usuario de Keycloak por la Admin API** (`manage-users`): correo, `emailVerified=true` (no hay SMTP), atributos `displayName` y `cotorra_user_id` y una credencial de contraseña no temporal con la contraseña recibida. Keycloak vuelve a aplicar su política.
     - Un 400 de política da 400 en `password` con `PASSWORD_POLICY_ERROR`.
     - Un 400 de correo da 400 en `email`.
     - Un 409 (el correo existe en Keycloak) da el mismo 409 genérico.
     - Otro fallo da 503.
     - En todos esos casos se revierte la transacción local.
  6. **Vínculo** `AspNetUserLogins` (`keycloak`, id de Keycloak) y commit. Si el commit falla después de crear el usuario de Keycloak, se borra en mejor esfuerzo (`DeleteUserAsync`) y se registra un aviso solo con IDs. Si eso también falla, la reconciliación (RF-15) lo verá como huérfano.
  7. Tras el commit, `AnnounceJoinAsync` y **201 sin sesión**. La primera entrada es por Keycloak: el invitado escribe otra vez su contraseña y da de alta TOTP (MFA obligatoria). El callback encuentra el vínculo y abre la sesión.
- **Contraseña en claro en la API:** solo existe en memoria durante la petición. No se guarda ni se registra (tampoco en excepciones ni en los cuerpos de error de la Admin API), viaja a Keycloak por la red interna y se aplica `KC_LOG_LEVEL` (RNF-03) por si Keycloak escribe el `WARN` de política con el correo.
- **Web:** `/register` e `/invite/:code` en `oidc` usan el formulario de registro de la app, que es el del sprint 007 (`PasswordField` con barra y lista, más la repetición), con el código de invitación. Con 201, navegan a `start?returnTo=…`, con `login_hint` (el correo; P-02, aprobada). Los errores van por campo, y el 403 y el 409 como texto genérico.
- **Tema:** el enlace «Regístrate» del login sigue yendo a `/register` de la app (D-32). La página `register` del tema queda sin uso y se conserva.
- **Pruebas:**
  - API (`OidcRegisterTests.cs`, seis categorías, con `FakeIdpAdmin`):
    - camino correcto;
    - validaciones;
    - 403 sin invitación, sin llamar a la Admin API ni consultar el correo;
    - 409 local y de Keycloak, con la invitación sin gastar;
    - 400 de política de Keycloak;
    - fallo tras crear en Keycloak con borrado compensatorio;
    - dos registros simultáneos con una invitación de un uso;
    - primer usuario sin invitación;
    - logs sin correo ni contraseña.
  - `KeycloakRealTests`: crear con contraseña por la Admin API y entrar con alta de TOTP.
  - e2e: `keycloak.spec.ts` actualizado (registro en la app, primera entrada con TOTP y sin invitación no se crea nada).

**Criterios de aceptación**

- Dado un código de invitación válido y datos válidos, entonces 201, existe el usuario en Keycloak vinculado al perfil local, la invitación está gastada y la primera entrada por Keycloak pide dar de alta TOTP y termina con sesión en la app.
- Dado un código inválido y un correo ya registrado, entonces 403 igual que con un correo nuevo, y el doble de la Admin API no recibe ninguna llamada (no se puede enumerar).
- Dado un correo existente en Keycloak, entonces 409 genérico, sin perfil local y con la invitación sin gastar.
- Dada una contraseña que Keycloak rechaza, entonces 400 en `password` y nada queda creado.
- Dado el realm, entonces `registrationAllowed` es `false` y la página de registro de Keycloak no está disponible (e2e o `KeycloakRealTests`).
- Los logs capturados no contienen el correo ni la contraseña.
- En `local` y `dual`, `POST /api/auth/oidc/register` da 404.

### RF-30 Prueba manual del escritorio antes del corte (la hace el usuario)

Decisión 18: la hace el usuario a mano, antes del corte, con los pasos que da el plan (T-71). Los agentes no ejecutan la app ni interactúan con el equipo.

- **Aviso:** un portable de verdad (`npm run build`) exige HTTPS en `COTORRA_APP_URL` (`desktop/src-tauri/src/origin.rs:78-84`) y una clave de firma, así que no puede apuntar a `http://localhost`. Hay dos opciones; la decisión 19 (P-05) elige la (a):
  - **(a, recomendada para empezar)** la compilación de depuración del escritorio (`npm run dev` en `desktop/`) contra el stack local en `oidc` (`http://localhost:5173`). Usa la misma WebView2, la misma política del webview y la misma comparación de origen, pero no es el exe portable;
  - **(b)** un portable de prueba firmado con una clave desechable (nunca la de producción), contra un entorno HTTPS de pruebas: un dominio temporal con su propio stack, o Caddy local con un certificado propio que hay que añadir a los de confianza de Windows.
- **Pasos** (documentados en `desktop/README.md`, «Lista de comprobación manual», puntos nuevos):
  1. entrar con «Entrar»: Keycloak se abre **dentro** de la ventana, no en el navegador del sistema;
  2. con una cuenta nueva (invitación), registrarse, dar de alta TOTP y guardar los códigos;
  3. cerrar sesión y entrar con TOTP;
  4. añadir una passkey de Windows Hello desde «Seguridad» (si el botón aparece) y entrar con ella;
  5. comprobar si una passkey creada en el navegador del mismo equipo sirve en el escritorio;
  6. cambiar la contraseña y volver a entrar;
  7. anotar las versiones de Windows y de WebView2 y el resultado (pasa, falla o parcial) en `tasks.md` (T-55).
- **Si la entrada sale de la ventana**, no se hace el corte: el escritorio dejaría de poder entrar.
- **Si fallan las passkeys**, no se bloquea el corte: en el escritorio se ofrece solo TOTP (RF-28).

**Criterios de aceptación**

- `desktop/README.md` tiene los pasos con el aviso del HTTPS.
- El resultado está anotado en `tasks.md` antes del corte, con las versiones.
- El paso 0 de RF-20 incluye «prueba del escritorio hecha».

## Requisitos no funcionales

### RNF-01 Seguridad del flujo OIDC

- PKCE S256, `state` y `nonce` obligatorios; validación de firma, `iss`, `aud`, `exp` y `nbf`, con un desfase de 30 s como `Program.cs:177`.
- `returnTo` solo relativo (RF-07).
- Ni los tokens de Keycloak ni el secreto del cliente llegan al navegador. El secreto solo va por entorno.
- Los metadatos y el JWKS se piden por la URL interna (`RequireHttpsMetadata=false` solo para ella, PdC P2). El `iss` esperado es el público.
- Cookie de correlación `SameSite=Lax`; cookie de refresh sin cambios (`Strict`, `Path=/api/auth`).

**Criterios de aceptación**

- Las pruebas de RF-07 y RF-08 cubren estado, nonce, firma, `iss`, `aud`, reutilización y redirección abierta.
- `rg -i "client_secret|OIDC_CLIENT_SECRET" web/` no encuentra nada.

### RNF-02 Aislamiento y CSP de `/idp`

- En `/idp` solo hay una CSP, la de Caddy: se quita la de Keycloak con `header_down`. Es la mínima que confirme la PdC P3, con este punto de partida: `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'`.
- `img-src data:` solo existe para el QR del alta de TOTP (D-44). La CSP de la app no lo incluye.
- WebAuthn no necesita ninguna directiva más: usa `navigator.credentials` y envía el resultado con el formulario del mismo origen.
- La CSP de la app (`infra/Caddyfile:75`) no cambia y solo se aplica fuera de `/idp`.
- **Riesgo aceptado con D-01:** un XSS en una página de `/idp` correría en el mismo origen que la app. Podría pedir `/api/auth/refresh` con la cookie y obtener un access token. Mitigaciones:
  - en `/idp` solo hay páginas del tema, sin datos de otros usuarios;
  - Keycloak escapa `kcContext`;
  - no hay recursos externos ni la consola de cuenta;
  - las versiones de Keycloak y Keycloakify van fijadas y se actualizan con sus avisos de seguridad;
  - la alternativa con subdominio queda documentada en `infra/PRODUCCION.md`.

**Criterios de aceptación**

- Dada una página de `/idp`, entonces la respuesta tiene exactamente una cabecera `Content-Security-Policy`, la de `/idp`. Dada una ruta de la app, entonces tiene la de siempre.
- Dadas `/idp/admin/…` y `/idp/realms/master/…` desde fuera, entonces 404.
- Dada la consola de cuenta (`/idp/realms/cotorra/account`), entonces no es accesible.

### RNF-03 Privacidad y logs

- La API y el gateway no registran `code`, `state`, tokens, correos ni contraseñas. La categoría de autenticación OIDC queda como mucho en Information, sin datos.
- Keycloak no tiene listeners de eventos de log y escribe en JSON.
- La PdC P12 demostró que, **con el nivel por defecto**, `UserResource` y `UsersResource` escriben correos en `WARN` cuando una contraseña de la Admin API incumple la política. Por eso el compose local y el de producción fijan:
  `KC_LOG_LEVEL=info,org.keycloak.services.resources.admin.UserResource:error,org.keycloak.services.resources.admin.UsersResource:error`
  Esto oculta todos los `WARN` de esas dos clases. La comprobación se repite al actualizar Keycloak.
- La herramienta de migración solo imprime IDs y totales.

**Criterios de aceptación**

- Una prueba con `CaptureLoggerProvider` (`api/tests/SomosCotorra.Api.Tests/Support/ApiFactory.cs`) recorre inicio, callback, alta, cambio de correo y borrado, y comprueba que los logs no contienen el correo, el código ni el id_token.
- `node .githooks/scan-leaks.mjs --all` sale limpio.

### RNF-04 Límites y fuerza bruta

- `GET /api/auth/oidc/start` y `/callback` usan la política `auth` (20 por 60 s y por IP, `Common/Options.cs:29-30`).
- El gateway aplica a `POST /idp/realms/cotorra/login-actions/*` una política por IP de 20 por 60 s (configurable), además del límite global. Se desactiva con `RateLimiting:Enabled=false`, solo en local.
- La detección de fuerza bruta del realm protege cada cuenta (RF-03).

**Criterios de aceptación**

- Dados 21 POST en 60 s desde una IP a `login-actions`, entonces el 21.º da 429 en el gateway (prueba de `RateLimitingTests`).

### RNF-05 Recursos y arranque

- Keycloak no pasa de 1 GB (`mem_limit`). La guía de producción recoge su consumo medido (PdC P10) y el total estimado del VPS (4 vCPU y 8 GB según `plan-arquitectura-y-fases.md:77`).
- `deploy.sh` espera hasta 600 s (`deploy.sh:146`). La PdC mide si construir la imagen de Keycloak en el VPS cabe en ese tiempo.

**Criterios de aceptación**

- `docker stats` en el ensayo de RF-20 muestra Keycloak por debajo de 1 GB en reposo y tras 20 inicios de sesión.

### RNF-06 Compatibilidad con los clientes existentes

- El `sub` del JWT, el `sst`, SignalR, LiveKit y `GET /api/me` no cambian.
- La versión publicada del escritorio entra sin actualizarse: el mismo origen sigue dentro de la ventana (`desktop/src-tauri/src/origin.rs:126-128`).
- Las sesiones abiertas antes del corte **se cierran** (decisión 14): todos vuelven a entrar con su contraseña de siempre y un segundo factor. Antes del corte, en `local` y en `dual`, siguen funcionando como hoy.

**Criterios de aceptación**

- En el ensayo de RF-20, una sesión abierta antes del corte **no** refresca después (decisión 14), y la app de escritorio (portable publicado) completa el inicio de sesión sin abrir el navegador del sistema. Se prueba sin inyectar teclas ni abrir el navegador del usuario.

### RNF-07 Pruebas y CI

- **Seis categorías** en todo código de la API (`.claude/skills/pruebas-api/SKILL.md`). Dobles propios:
  - `FakeOidcProvider`: discovery, JWKS con una clave RSA generada en la prueba y un endpoint de token con claims configurables;
  - `FakeIdpAdmin`: implementa `IIdpAdminClient`, en el patrón de `FakeLiveKitRooms`.
  Sin librerías de mocks.
- `ApiFactory.CreateUserAsync` y `LoginAsync` (`Support/ApiFactory.cs:109-132`) pasan a abrir la sesión con `TokenService` (helper `SignInAsync`), sin depender del endpoint de login. Las pruebas del login por contraseña siguen en `AuthTests` mientras exista el modo `local`.
- `EndpointMapTests` (`EndpointMapTests.cs:32-41`) incluye las rutas nuevas.
- `KeycloakRealTests` (Testcontainers, imagen de `infra/keycloak.Dockerfile` o la oficial con el realm de prueba) cubre la importación de hashes y la tabla de vectores.
- CI (`.github/workflows/ci.yml`):
  - el job `web` cubre `web/idp-theme/`;
  - un job `idp-theme` nuevo (Node 22, Java 21 y Maven) genera el JAR;
  - el job `imagenes` construye `infra/keycloak.Dockerfile` (`ci.yml:113-127`).
- MFA en las e2e (D-45): un generador TOTP RFC 6238 propio en `support.ts` (`node:crypto`, sin dependencias), el autenticador virtual de Chromium para las passkeys y el uso de un código de recuperación.
- e2e: un helper que completa los formularios del tema real. `global-setup.ts` y `support.ts` (`web/e2e/global-setup.ts:28-40`, `web/e2e/support.ts:94`, `:197-205`) se adaptan al modo `oidc`, y `sesion.spec.ts` y `perfil.spec.ts`, a los flujos nuevos.

**Criterios de aceptación**

- `dotnet test api/SomosCotorra.slnx`, `npm run build`, `npm run lint`, `npm test`, `npm run build:idp-theme` y `npm run test:e2e` (con el stack local en `oidc`) en verde.

### RNF-08 Dependencias y versiones

- NuGet nuevo: solo `Microsoft.AspNetCore.Authentication.OpenIdConnect`, alineado con JwtBearer 10.0.16.
- npm nuevo: `keycloakify` (devDependency, versión exacta) y `@fontsource-variable/instrument-sans` **5.3.1** (dependency, versión exacta; fuente de las pantallas de acceso, D-26, aprobada por el usuario).
- Imágenes: Keycloak, y la de construcción con Node, JDK y Maven, fijadas por digest.
- La versión de Keycloak y la de Keycloakify se fijan según la PdC P1 y se anotan en `poc.md` y en `infra/PRODUCCION.md`.

**Criterios de aceptación**

- `git diff` de los `.csproj` y de `web/package.json` solo añade esas dependencias.

### RNF-09 Accesibilidad del tema

Los mismos criterios del sprint 007:

- etiqueta asociada;
- requisitos y fortaleza enlazados con `aria-describedby`;
- estado de cada requisito anunciado en texto;
- ojo con `aria-pressed`;
- `:focus-visible` y `prefers-reduced-motion`;
- errores con `role="alert"`.

**Criterios de aceptación**

- La prueba de Vitest de las páginas del tema comprueba los nombres accesibles y `aria-describedby`, y el recorrido con teclado del registro alcanza todos los controles.

### RNF-10 Reversibilidad

- Ningún paso destructivo sin una copia previa.
- La herramienta es idempotente y tiene `--dry-run`.
- El cambio de modo no exige recompilar ni migrar datos.
- Las migraciones de EF del plan solo añaden columnas y tablas nulables hasta RF-21.
- La reversión solo existe dentro de la ventana de 7 días (D-14, propuesta) y supone entrar sin MFA: la decide el usuario expresamente.

**Criterios de aceptación**

- Volver de `oidc` a `local` en el ensayo de RF-20 no requiere restaurar ninguna copia.

### RNF-11 Rediseño compatible con la CSP y sin recursos externos

- Sin atributos `style` ni la prop `style` de React en `AuthLayout`, en las páginas de acceso ni en el tema. La CSP de la app tiene `style-src 'self'` (`infra/Caddyfile:75`). El panel no tiene valores variables por elemento: los avatares usan `--avatar` y el turno se escalona con clases.
- Sin Google Fonts, `unpkg` ni ningún otro origen externo. No se usa nada de `design/` (`support.js` carga React de `unpkg.com`).
- Logo: `/images/cotorra-isotipo-128.png` (11 KB), en la misma ruta absoluta que usan el rail y el login actual (`web/src/pages/AppLayout.tsx:113`, `AuthPages.tsx:17`). En el tema funciona porque `/idp` comparte origen con la app (D-01): Caddy y Vite sirven `/images/` desde `web/public/`. No se añaden imágenes nuevas. Si se eligiera un subdominio, el tema tendría que llevar el logo en su JAR, importado como módulo (pregunta abierta de D-01).
- **Instrument Sans autoalojada como dependencia npm** (D-26):
  - paquete `@fontsource-variable/instrument-sans` 5.3.1 (eje `wght`), con los subconjuntos `latin` y `latin-ext`;
  - `web/src/styles.css` referencia los `woff2` desde el paquete (`@fontsource-variable/instrument-sans/files/…`) **sin copiarlos** a `web/src/assets/fonts/`;
  - en esa carpeta quedan la licencia OFL 1.1 (`OFL-InstrumentSans.txt`) y la anotación en `README.md`: origen, versión y peso (30 092 y 11 144 bytes);
  - `@font-face` con `font-display: swap` y los rangos Unicode del paquete;
  - se aplica solo a `.auth-layout` (`--font-auth`).
- Las fuentes del tema son las de `web/src/assets/fonts/` y la del paquete de Instrument Sans: Vite las empaqueta en el JAR y se sirven desde `/idp/resources/…`, del mismo origen. Ni la CSP de la app (`default-src 'self'`, `infra/Caddyfile:75`) ni la de `/idp` (RNF-02) necesitan un `font-src` externo.

**Criterios de aceptación**

- `rg -n "style=|fonts.googleapis|unpkg" web/src/components/AuthLayout.tsx web/src/pages/AuthPages.tsx web/idp-theme` no encuentra nada.
- Dadas `/login` en producción (imagen de Caddy) y `/idp/realms/cotorra/...`, entonces la consola del navegador no tiene violaciones de CSP.
- Dadas esas dos páginas, entonces Instrument Sans se descarga del mismo origen (`/assets/…` en la app, `/idp/resources/…` en el tema) y `document.fonts.check('16px "Instrument Sans"')` da `true` tras cargar. No hay peticiones a terceros (red de Playwright).
- Dado `web/src/assets/fonts/`, entonces está `OFL-InstrumentSans.txt`, no hay ningún `woff2` de Instrument Sans y el README recoge el paquete, la versión y el peso de los archivos.

### RNF-12 Tamaños de ventana, movimiento y accesibilidad del rediseño

- **Móvil (320-640 px):** una columna, sin panel (oculto por debajo de 880 px, D-25) y sin desplazamiento horizontal. El zoom al 200 % sigue siendo usable.
- **Escritorio Tauri:** la ventana mide 1280×800 por defecto y 900×600 como mínimo (`desktop/src-tauri/src/lib.rs:76-77`). Con 900 px caben las dos columnas. Con 600 px de alto, el registro (con barra y lista) es más alto que la ventana: la columna del formulario se desplaza y el centrado vertical no recorta la parte de arriba (se usa `margin-block: auto`, no `justify-content: center` sobre contenido que desborda).
- **Contraste AA** en todo el texto: el pie usa `--dim`, no #5C5C66. El texto oscuro sobre el panel lima ya cumple.
- **Foco:** se mantiene el contorno lima de `:focus-visible` de la app, y no el `outline: none` del diseño.
- **Movimiento:** el turno de quien habla y las barras se desactivan con `prefers-reduced-motion`. En reposo todas las personas muestran «conectado».
- **Texto decorativo del panel:** el compositor inerte (`.auth-composer-text`, `web/src/styles.css:260`) tiene un contraste de 4,18:1. Se acepta porque el panel es decoración (`aria-hidden`) y está exento de los requisitos de contraste.
- **Encabezados:** un `h1` por pantalla (el titular). «Cotorra» deja de ser `h1`.

**Criterios de aceptación**

- Capturas de Playwright de `/login` y `/register` a 360×740, 900×600 y 1280×800 sin desplazamiento horizontal, con el botón de enviar alcanzable y el panel visible solo a partir de 880 px.
- Dado `prefers-reduced-motion: reduce` (emulado en Playwright), entonces los elementos del panel no tienen animación.
- El recorrido con teclado de `/login` y `/register` alcanza todos los controles con el contorno visible.

### RNF-13 Hora sincronizada y RP ID estable

- El VPS mantiene la hora con NTP (`timedatectl` muestra `System clock synchronized: yes`), porque TOTP depende de ella (D-41). La guía lo incluye entre las comprobaciones previas al despliegue y al corte.
- El RP ID de WebAuthn (D-36) no cambia sin un plan propio: cambiarlo invalida todas las passkeys, y los usuarios tendrían que entrar con TOTP o con un código de recuperación y volver a darlas de alta.
- En local, el RP ID es `localhost` sobre `http://localhost`, que el navegador acepta como contexto seguro. En producción se exige HTTPS.

**Criterios de aceptación**

- `infra/PRODUCCION.md` contiene la comprobación de NTP y el aviso sobre el RP ID.
- El realm de producción toma el RP ID de `APP_DOMAIN` por entorno, sin dominio literal en el JSON.
