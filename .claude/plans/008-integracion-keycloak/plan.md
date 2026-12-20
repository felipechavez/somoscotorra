# Integración de Keycloak: plan técnico

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [tasks.md](tasks.md)

Las rutas de la API son relativas a `api/src/SomosCotorra.Api/` y las de la web, a `web/`, salvo que se indique otra cosa.

## Hechos del código que condicionan el diseño

**Identidad y sesión**

- `User` hereda de `IdentityUser<Guid>` (`Auth/User.cs:5`) y tiene `DeletedAt` (`:11`). El contexto es `IdentityUserContext<User, Guid>` (`Data/SomosCotorraDbContext.cs:15`), sin roles.
- `AspNetUserLogins` ya existe: su clave primaria es (`LoginProvider`, `ProviderKey`) y su FK a `AspNetUsers` borra en cascada (`Data/Migrations/20261205043913_InitialCreate.cs:76-94`). Por eso el vínculo no necesita una tabla nueva.
- El access token lleva `sub`, `jti` y `sst`, y se firma con HS256 (`Auth/TokenService.cs:25-45`, `sst` en `:35`). El refresh es opaco, se guarda hasheado y rota por familias (`:51-67` y `:74-105`); `RotateAsync` ya rechaza las cuentas con `DeletedAt` (`:100`). Hay `FindActiveFamilyAsync` y `RevokeAllAsync` (`:117-133`).
- `SessionValidator` compara `sst` con el stamp y rechaza `DeletedAt` (`Auth/SessionValidator.cs:16-31`). Se engancha en `OnTokenValidated` (`Program.cs:190`).
- La cookie `somoscotorra_refresh` usa `Path=/api/auth`, HttpOnly y `SameSite=Strict` (`Auth/AuthEndpoints.cs:21-22`, `:177-183`). Como `/api/auth/oidc/*` cae dentro de esa ruta, `start` puede identificar la familia actual sin rotarla. `/api/me/*` queda fuera, y por eso la reautenticación va como claim (`rat`).
- El registro usa un bloqueo consultivo (`AuthEndpoints.cs:25`, `:63`), la regla del primer usuario (`:64`), el consumo de la invitación (`:67-72`), la membresía (`:85-89`) y el anuncio tras el commit (`:91`). `StartSessionAsync` y `BuildResponse` son `internal` (`:160-172`).
- El login usa un hash ficticio contra la enumeración y el bloqueo de Identity (`AuthEndpoints.cs:97-126`). Identity aplica la política en `Program.cs:150-154` y el bloqueo (5 intentos, 15 min) en `:155-157`.
- Cambiar el correo, la contraseña y borrar la cuenta pasan por `CurrentPassword.VerifyAsync` (`Account/AccountEndpoints.cs:83`, `:116`, `:168`). El borrado bloquea la fila con `FOR UPDATE` (`:176`), da 409 si el usuario es Owner (`:180-185`), anonimiza (`:208-221`) y emite los eventos tras el commit (`:226-229`).
- Límites: la política `auth` es de 20 por 60 s y por IP (`Program.cs:199-211`, `Common/Options.cs:29-30`), y las políticas por usuario se definen en `Program.cs:214-229`. Access de 15 min y refresh de 30 días (`Common/Options.cs:11`, `:18`).
- La API no configura Data Protection (no aparece en `api/src`). Las claves que usaría el manejador OIDC para proteger el estado serían efímeras: un reinicio en mitad de un inicio de sesión lo invalida y el usuario tiene que repetirlo.
- Los paquetes son JwtBearer 10.0.16 e Identity 10.0.16, sin OIDC. JwtBearer ya trae `Microsoft.IdentityModel.Protocols.OpenIdConnect` como dependencia transitiva.

**Gateway e infraestructura**

- El gateway solo enruta `/api/**`, `/hubs/**` y `/health` (`api/src/SomosCotorra.Gateway/appsettings.json:10-37`), con un único cluster `api`. Tiene un limitador global (`Program.cs:46-57`), forwarded headers (`:106`), 404 para el webhook de LiveKit (`:122-123`) y `MapReverseProxy` (`:126`). `LogPrivacy` deja Hosting y YARP en Warning, así que las querys de `/idp` no se registran (`LogPrivacy.cs:11-15`).
- Caddy aplica la CSP de la app a **todo** el sitio (`infra/Caddyfile:75`, con `script-src 'self'` y `form-action 'self'`). El webhook está bloqueado (`:80-83`), el backend va al gateway (`:94-97`), luego están las releases de escritorio (`:104-118`) y la SPA como alternativa (`:121-136`). Una ruta `/idp` sin un `handle` propio caería en la SPA.
- En producción, Caddy (172.29.240.2) y el gateway (.3) tienen IP fija dentro de la subred 172.29.240.0/24 (`infra/docker-compose.prod.yml:42`, `:136`, `:285-286`). La API solo confía en el gateway (`:77-78`). PostgreSQL crea solo la base `somoscotorra` (`:146-160`), y ningún servicio tiene `mem_limit`.
- `infra/backup.sh:40` vuelca solo `POSTGRES_DB`, y `:46-51` copia los buckets. `infra/restore.sh:108-137` restaura en una base temporal y la intercambia con la API parada.
- `infra/deploy.sh` está instalado fuera del clon (`:9-10`), ejecuta `backup.sh` del clon antes del checkout (`:122`) y levanta con `up -d --build --wait --wait-timeout 600` (`:144-149`). Construye las imágenes en el VPS, sin registro. **No se modifica.**
- `infra/caddy.Dockerfile:3-13` compila la web con Node 22 dentro de la imagen de Caddy. CI construye las imágenes de la API, el gateway y Caddy (`.github/workflows/ci.yml:113-127`), y el job `web` ejecuta build, lint y test (`:42-61`).
- En el equipo de desarrollo hay Node v22.23.4 y Docker 29.9.2, pero **no hay `java` ni `mvn`** (comprobado al planificar). Keycloakify los necesita para generar el JAR.

**Web y escritorio**

- Rutas `/login`, `/register` e `/invite/:code` (`App.tsx:19-21`). Las páginas están en `pages/AuthPages.tsx` (login `:34-73`, registro `:75-123`, `PasswordField` y repetición `:112-113`, invitación `:136-169`).
- `PasswordField` solo depende de `Field`, `icons` y `passwordPolicy` (`components/PasswordField.tsx:1-4`). `Field` es un `input` con etiqueta y `aria-describedby` (`components/Field.tsx:13-26`). La política es ASCII (`components/passwordPolicy.ts:5-11`), igual que la de Identity.
- El access token vive solo en memoria. El refresh es single-flight y usa Web Locks entre pestañas (`api/session.ts:68-81`), y `restoreSession` restaura la sesión al cargar (`:120-127`, usado en `auth/AuthContext.tsx:30-41`). Tras volver del callback, la SPA recupera la sesión sin cambios.
- Configuración de usuario: el formulario de correo pide la contraseña (`account/AccountSection.tsx:131-156`), el de contraseña está en `:164-204` y la zona de peligro pide la contraseña en `account/DangerZoneSection.tsx:34-52` y `:80-81`.
- El proxy de Vite cubre `/api`, `/health` y `/hubs` (`vite.config.ts:13-18`), y las e2e usan `http://localhost:5173` (`playwright.config.ts:16`). Registran por `/api/auth/register` y por el formulario (`e2e/global-setup.ts:28-40`, `:71`; `e2e/support.ts:94`, `:197-205`).
- El escritorio compara por **origen** (`desktop/src-tauri/src/origin.rs:126-128`), y lo que queda fuera se abre en el navegador del sistema (`webview_policy.rs:19-27`). Con `/idp` en el mismo origen, la versión publicada no cambia.

**Diseño del login (`design/Cotorra Login UI redesign/`)**

- `design/` no se versiona: el usuario aprobó ignorarla y `.gitignore:58` la excluye desde `0a73ea3`. Al planificar no estaba ignorada.
- El prototipo `Cotorra Login.dc.html` es solo la pantalla de entrada. Usa estilos en línea en todo el marcado, Google Fonts (Instrument Sans, Bricolage Grotesque y JetBrains Mono 500, líneas 11-12) y un entorno de ejecución (`support.js`) que carga React de `unpkg.com`. Nada de eso es compatible con la CSP de la app (`infra/Caddyfile:75`) ni se reutiliza.
- La paleta coincide casi exactamente con los tokens (`web/src/styles.css:41-94`): #C8F26A frente a `--accent` #c6f36b, #111113 frente a `--bg-rail` #111114, y #9A9AA6 = `--muted`. Bricolage y JetBrains Mono ya están autoalojadas (`web/src/styles.css:10-39`, `web/src/assets/fonts/`). Instrument Sans, no: el usuario decidió autoalojarla y aprobó instalarla como dependencia npm (D-26). A diferencia de las otras dos, cuyos `woff2` se copiaron (`web/src/assets/fonts/README.md:1-13`), se referencia desde el paquete.
- El logo del diseño mide 48×48 px (2,8 KB) y se pinta a 36 px. El isotipo existente `web/public/images/cotorra-isotipo-128.png` pesa 11 KB y ya se usa en el login (`AuthPages.tsx:17`).
- La ventana de escritorio mide 1280×800 por defecto y 900×600 como mínimo (`desktop/src-tauri/src/lib.rs:76-77`). La regla de rejilla del diseño da dos columnas a partir de unos 880 px.
- Las e2e dependen del encabezado «Iniciar sesión» (`web/e2e/sesion.spec.ts:65`, `:71`, `:83`) y de `getByLabel("Contraseña")` sin `exact` en el login (`:75`, `:91`). Con un ojo en el login, esas búsquedas serían ambiguas por el botón «Mostrar contraseña». El registro ya usa `exact: true` (`web/e2e/support.ts:200`, `sesion.spec.ts:104`).
- Ya hay estilos de `prefers-reduced-motion` (`web/src/styles.css:658`).

**MFA y escritorio**

- La política del webview deniega cualquier permiso que no sea el micrófono (`desktop/src-tauri/src/webview_policy.rs:32-42`). No se sabe si WebAuthn o Windows Hello pasan por ahí en WebView2. Cambiarla exige una versión nueva del escritorio.
- La consola de cuenta de Keycloak está deshabilitada (`poc.md`, «Otros hallazgos», 5), así que la gestión de la MFA tiene que ir por `kc_action` y por la API.
- La API ya tiene el patrón para endpoints de cuenta con reautenticación y límite `account` (`Account/AccountEndpoints.cs:32-42`) y de subcomandos fuera del servidor web (`idp-migrate`, RF-16).

**Pruebas**

- `ApiFactory.CreateUserAsync` crea el usuario con `UserManager` y entra por `/api/auth/login` (`api/tests/SomosCotorra.Api.Tests/Support/ApiFactory.cs:109-132`). Lo usan unos 27 archivos de pruebas, así que cambiar el helper concentra el impacto. `EndpointMapTests.cs:32-41` fija el mapa de rutas de autenticación. `LiveKitRealTests.cs` es el patrón de prueba contra un servicio real con Testcontainers.

## 0. Incremento 0: prueba de concepto (T-01 a T-04)

Objetivo: responder a P1-P12 de RF-01 antes de comprometer el diseño.

- **Entorno (T-01).** `infra/keycloak.Dockerfile`, `keycloak-db-init` y el servicio `keycloak` en el compose local. Es el esqueleto del incremento 1 y se conserva. El JAR del tema se construye **dentro de Docker** (etapa con Node 22, JDK 21 y Maven), porque el equipo no tiene Java ni Maven. Instalarlos localmente requiere la aprobación del usuario.
- **Flujos (T-02).** Una app mínima desechable con el manejador OIDC oficial, en el directorio temporal de la sesión y **fuera del repositorio**. Comprueba P2, P3, P6, P7, P8 y P11, incluida la cookie `Strict` emitida en el callback y leída después. Con el portable publicado del escritorio apuntando a un entorno local se prueba P8, sin inyectar teclas ni abrir el navegador del usuario.
- **Hashes, política y Admin API (T-03).** Scripts desechables fuera del repositorio:
  - generan hashes con `PasswordHasher<User>` y con SHA-256, los importan por la Admin API y prueban el login directo en un realm de prueba (P4);
  - comprueban la tabla de vectores con `regexPattern` (P5);
  - ejercitan crear, actualizar el correo, cerrar sesión por `sid`, cerrar todas las sesiones y borrar (P9);
  - miden RAM y tiempos (P10) y revisan los logs (P12).
- **Ampliación por MFA (T-54).** Con el mismo entorno desechable de la PdC, responde a P13-P16:
  - si TOTP, los códigos de recuperación y WebAuthn como segundo factor tienen soporte completo en 26.8.2, y qué `.ftl` usan;
  - `acr` con niveles en el id_token, también tras `max_age=0`;
  - el QR con `img-src data:`;
  - passkeys en Chromium con el autenticador virtual (CDP).
  Las respuestas se añaden a `poc.md`. **Nada de esto está verificado todavía**: la imagen de Keycloak no está en el equipo (solo una imagen ajena a este proyecto, que no se usa) y no se ha descargado.
- **Passkeys en el escritorio (T-55, manual, la hace el usuario).** Es la prueba P17 de RF-28. Es puerta solo de las passkeys en el escritorio y no bloquea T-04 ni el incremento 1.
- **Informe y puerta (T-04).** `poc.md` en esta carpeta, revisión del `supervisor` y **visto bueno del usuario**. Si P4 falla, el usuario elige la alternativa de D-13 antes del incremento 4. Con la MFA en el alcance, T-04 espera también a T-54. La MFA es obligatoria (decisión 13).

## R. Incremento R: rediseño del acceso en la app (T-49 a T-53)

No depende de Keycloak ni de la prueba de concepto. Se puede hacer en paralelo al incremento 0 y publicarse en modo `local`. Va antes del incremento 1 porque el tema reutiliza su componente. Las tareas llevan los números T-49 a T-53 para no renumerar el resto.

- **Componentes (T-49).**
  - `web/src/components/AuthLayout.tsx`, con las props `title`, `subtitle`, `children` y `footer?`:
    - columna del formulario: cabecera con el isotipo a 36 px y «Cotorra», `h1` y subtítulo, `children` y pie «© {año} Cotorra»;
    - `AuthPreview`: el panel decorativo `aria-hidden`. Lleva el titular «Habla, escribe, quédate.», la sala de voz «Sala de estar» con contador y cuatro participantes ficticios (Lucía, Mateo, Vale y «Dani (tú)»), cada uno con estado y barras, y el canal `#planes-del-finde` con dos mensajes y un compositor decorativo inerte. No tiene cronómetro ni etiqueta «VOZ».
  - `web/src/components/PasswordInput.tsx`: el campo con el ojo del sprint 007, sacado de `PasswordField.tsx:13-41`. `PasswordField` pasa a componerlo y conserva su DOM (barra y lista).
  - Ni el uno ni el otro dependen de React Router, la API ni el contexto de autenticación: el tema podrá importarlos.
- **Fuente (T-50).** Instrument Sans autoalojada como dependencia npm (D-26, aprobada por el usuario):
  - `@fontsource-variable/instrument-sans` **5.3.1**, versión exacta en `dependencies` de `web/package.json`;
  - dos `@font-face` en `web/src/styles.css` que referencian `@fontsource-variable/instrument-sans/files/instrument-sans-{latin,latin-ext}-wght-normal.woff2` desde el paquete, **sin copiar los `woff2`**; Vite los copia al build con hash, en la app y en el JAR del tema;
  - `font-display: swap`, los rangos Unicode del paquete y el token `--font-auth: "Instrument Sans", var(--font-sans)`, que solo usa `.auth-layout`;
  - `web/src/assets/fonts/` solo recibe `OFL-InstrumentSans.txt` y la anotación en `README.md` (paquete, versión y peso medido: 30 092 y 11 144 bytes).
- **Estilos (T-50).** Sección «4 Autenticación» de `web/src/styles.css` (sustituye a `:182-187`):
  - clases `.auth-layout`, `.auth-main`, `.auth-brand`, `.auth-title`, `.auth-form`, `.auth-footer`, `.auth-preview` y sus partes;
  - el estilo de los campos dentro de `.auth-form` (48 px de alto, `--r-md`, borde `--border-subtle` y foco con `--accent-soft`);
  - panel animado (decisión 8 del usuario), aceptado tal cual en `fa788d0`:
    - reutiliza las clases de la sala de voz y del chat reales (`voice-room`, `voice-participants`, `speaking-bars`, `message`, `composer-row`);
    - `@keyframes` del turno de quien habla (cuatro personas, 2 s cada una, con retardos escalonados, que alternan entre «conectado» y «hablando») y de las barras, sin JavaScript;
    - todo se desactiva en el bloque de `prefers-reduced-motion`;
  - `@media (max-width: 55rem)` oculta `.auth-preview`;
  - `margin-block: auto` para centrar sin recortar.
  Sin tokens nuevos: los avatares del panel usan `--avatar`, sin tonos propios.
- **Páginas (T-51).** `web/src/pages/AuthPages.tsx`:
  - `AuthShell` se sustituye por `AuthLayout`, con los titulares de D-29;
  - el login usa `PasswordInput`, y el botón muestra «Entrando…» mientras envía;
  - el registro conserva `PasswordField` y «Repite la contraseña»;
  - la invitación y su error, con el mismo marco.
  La rama `oidc` de T-33 se escribirá ya sobre este marco.
- **Pruebas (T-52).**
  - Vitest: `AuthLayout.test.tsx` (sin «¿La olvidaste?», «Privacidad» ni «Términos»; panel `aria-hidden` sin enfocables; un solo `h1`), `PasswordInput.test.tsx` y `AuthPages.test.tsx` (login con ojo sin barra, registro intacto).
  - e2e: `exact: true` en `sesion.spec.ts:75` y `:91`, y el titular nuevo en `:65`, `:71` y `:83`.
  - Las capturas de RNF-12 (360×740, 900×600 y 1280×800, más movimiento reducido) van en una spec nueva (`e2e/acceso.spec.ts`), siguiendo el patrón de `capturas.spec.ts`.
- **Revisión (T-53).**

## 1. Incremento 1: Keycloak local, realm y tema (T-05 a T-12)

**Imagen y compose (T-05).** `infra/keycloak.Dockerfile` con tres etapas:

1. `theme`: Node 22, JDK 21 y Maven; ejecuta `npm ci` y `npm run build:idp-theme` en `web/`.
2. `builder`: `quay.io/keycloak/keycloak@sha256:…`; copia el JAR a `/opt/keycloak/providers` y ejecuta `kc.sh build`.
3. Final: `start --optimized --import-realm`.

Se añade `infra/keycloak.Dockerfile.dockerignore`, que deja pasar `web/` e `infra/keycloak/`, como `caddy.Dockerfile`.

- `infra/keycloak/init-db.sh` es idempotente: crea el rol y la base `keycloak` si no existen, con la contraseña por entorno.
- Compose local: el servicio `keycloak-db-init` y `keycloak` en `127.0.0.1:8090:8080`. Variables: `KC_HOSTNAME=${WEB_ORIGIN:-http://localhost:5173}/idp`, `KC_HOSTNAME_ADMIN`, la base de datos y el administrador inicial. La API recibe `Auth__Mode: ${AUTH_MODE:-local}`, `Oidc__*` e `IdpAdmin__*` (URL interna `http://keycloak:8080/idp`), y el gateway, la dirección del cluster `keycloak`.
- `KC_LOG_LEVEL=info,org.keycloak.services.resources.admin.UserResource:error,org.keycloak.services.resources.admin.UsersResource:error` en el servicio `keycloak`. Con el nivel por defecto, esas dos clases registran correos (`poc.md`, P12; RNF-03).
- `keycloak-db-init` y `keycloak` salen del perfil `idp` que dejó la PdC (RF-02 pide que arranquen con un `up` normal).
- `infra/.env.example`: variables nuevas con `changeme` o vacías.

**Realm (T-06).** `infra/keycloak/realm-cotorra.json` según RF-03, con los secretos y orígenes como `${VAR}` (PdC P11). Incluye los clientes `cotorra-api` y `cotorra-admin`, el perfil declarativo con `displayName`, los mappers `display_name`, `sid` y `cotorra_user_id`, la política de D-04 (con `[\s\S]*`, RF-05), la fuerza bruta, los tiempos de sesión, `es` y ningún listener de eventos. Además:
- `account` y `account-console` deshabilitados;
- acciones requeridas: habilitadas `UPDATE_PASSWORD`, `CONFIGURE_TOTP`, `webauthn-register` y `CONFIGURE_RECOVERY_AUTHN_CODES` (MFA); deshabilitadas todas las demás (`webauthn-register-passwordless`, `UPDATE_PROFILE`, `UPDATE_EMAIL`, `VERIFY_EMAIL`, `delete_account`, `delete_credential`…), porque hoy `?kc_action=` las abre;
- MFA (RF-23, T-56):
  - política OTP y política WebAuthn, con el RP ID por entorno (D-36);
  - flujo del navegador con **un único subflujo de nivel 2** (`cotorra level 2`), que agrupa la contraseña, el segundo factor y el alta de TOTP y da `acr` = 2. El cliente `cotorra-api` exige `minimum.acr.value` 2, la concesión directa se deniega (`deny-access-authenticator`) y `admin-cli` y `security-admin-console` están deshabilitados en el realm. **No se usan dos niveles**: con la contraseña sola en el nivel 1, una sesión de Keycloak de ese nivel permitía cambiar la contraseña sin segundo factor (hallazgo de la revisión del incremento 1; detalle y avisos en RF-23);
  - un realm ya importado con el flujo anterior sigue siendo vulnerable: hay que borrarlo para que se importe el corregido (P11). Ningún cliente puede tener un flujo propio, porque quedaría fuera de la MFA;
  - códigos de recuperación;
  - **obligatoria para todos** (decisión 13): el segundo factor es `REQUIRED` en el flujo y no hay variante opcional. Si algún día cambiara, haría falta la consola o la Admin API, porque la reimportación se ignora (P11);
- el scope `kc-admin-api` asignado a `cotorra-admin` (P9).

El registro abierto queda sujeto a la decisión abierta A-01.

**Gateway (T-07).** En `appsettings.json`:

- cluster `keycloak` (dirección por configuración);
- rutas `idp-realm` (`/idp/realms/cotorra/{**catch-all}`) e `idp-resources` (`/idp/resources/{**catch-all}`) con las mismas transformaciones;
- ruta `idp-login` para `POST` a `/idp/realms/cotorra/login-actions/{**catch-all}`, con la política nueva `idp-login` (20 por 60 s y por IP, `RateLimitingOptions` del gateway).

Lo que no encaja en ninguna ruta da 404. Las pruebas van en `RoutingTests` (admin y master, 404) y `RateLimitingTests` (la petición 21 da 429).

**Vite (T-08).** `"/idp": { target }` en `vite.config.ts`.

**Tema (T-09).**

- `web/idp-theme/`, con el código en `src/` (esqueleto de la PdC: `src/main.tsx`, `src/login/{KcPage,Template,i18n,KcContext}.ts(x)` y `src/kc.gen.tsx`):
  - `main.tsx` (entrada de Keycloakify), `KcPage.tsx` (enrutador de páginas) e `i18n.ts` (español y mensajes propios). El mensaje de `regexPattern` repite como literal el texto de `PASSWORD_POLICY_ERROR`, porque Keycloakify evalúa los mensajes al construir el JAR (P5); una prueba comprueba que ambos coinciden;
  - `pages/Login.tsx`, `pages/Register.tsx`, `pages/LoginUpdatePassword.tsx`, `pages/Error.tsx` e `pages/Info.tsx`;
  - `Template.tsx` sobre `AuthLayout` (incremento R), con `doUseDefaultCss=false` para que solo se apliquen `styles.css` y, si hace falta, unas reglas mínimas para las clases `kc*` de las páginas por defecto;
  - el titular de cada página según D-29;
  - en `Login.tsx`, `PasswordInput` y el enlace «Regístrate» a `/register` (D-32).
- `web/idp-theme/vite.config.ts` con el plugin de Keycloakify: Keycloakify 11 solo lee un `vite.config.*` en la raíz del proyecto, así que no sirve un `web/vite.idp.config.ts` (`poc.md`, «Otros hallazgos», 1). Scripts `build:idp-theme` (ya existe) y, si hace falta, `dev:idp-theme`.
- Pendiente según la PdC y su revisión:
  - en la PdC los botones del ojo salían sin icono y las páginas por defecto sin los estilos de `web/src/`;
  - el indicador de fortaleza **no se ha demostrado** dentro del tema;
  - el mensaje de cuenta bloqueada de Keycloak delata la cuenta (A-05).
  T-09 debe resolver los dos primeros puntos, demostrar el indicador en `register` y `login-update-password` y aplicar lo que decida el usuario en A-05.
- Importa `../src/components/{AuthLayout,Field,PasswordField,PasswordInput,icons,passwordPolicy}` y `../src/styles.css`, que incluye las fuentes autoalojadas: Vite las empaqueta en el JAR y se sirven desde `/idp/resources/…`. El isotipo se pide por su ruta absoluta del mismo origen (`/images/cotorra-isotipo-128.png`, RNF-11). La PdC P3 comprueba fuentes y logo con la CSP de `/idp`.
- Pruebas de Vitest de `Register` y `LoginUpdatePassword` con un `kcContext` simulado (`createGetKcContextMock` de Keycloakify): no se envía con la política incumplida o la repetición distinta, el error del servidor aparece en el campo y se cumplen las comprobaciones de accesibilidad de RNF-09.
- `tsconfig` y ESLint incluyen `idp-theme/`. `vitest` (`vite.config.ts:22`) amplía `include` a `idp-theme/**/*.test.tsx`.

**Tema: pantallas de MFA (T-57).**
- Páginas propias de RF-24 sobre `AuthLayout`, con los `.ftl` que confirme P13: alta y uso de TOTP, alta y uso de passkey, error de WebAuthn, selección de método y códigos de recuperación.
- Hay que revisar si Keycloakify las trae por defecto y si su script de WebAuthn cumple la CSP de `/idp`.
- Pruebas de Vitest con `kcContext` simulado.

**Política coherente (T-10).**

- `web/src/components/passwordPolicy.vectors.json`.
- `passwordPolicy.test.ts` recorre los vectores.
- `PasswordPolicyTests` de la API recorre los mismos vectores (leídos del JSON por ruta relativa al repositorio) contra Identity.

**CI (T-11).**

- Job `idp-theme` en `ci.yml`: `actions/setup-java` fijado por SHA (Temurin 21; Maven viene en `ubuntu-latest`), Node 22 y `npm run build:idp-theme`.
- `imagenes` añade `docker build -f infra/keycloak.Dockerfile .`.

## 2. Incremento 2: API, modos, OIDC y perfil local (T-13 a T-21)

**Modos (T-13).**

- `Common/Options.cs`:
  - `AuthOptions.Mode` (enum `Local`, `Dual`, `Oidc`) y `ReauthMinutes = 5`;
  - `OidcOptions`: `Authority` pública, `MetadataAddress` interna, `ClientId`, `ClientSecret`, `ReconcileMinutes`, `OrphanGraceHours`, `DeleteOrphans` y `MaxMissingRatio`;
  - `IdpAdminOptions`: `BaseUrl` interna, `Realm`, `ClientId`, `ClientSecret` y `RequestTimeoutSeconds = 3`.
- La validación al arrancar solo se aplica si el modo no es `Local`.
- `Auth/AuthModeFilter.cs`: un filtro de endpoint que devuelve 404 según la tabla de RF-06.
- `GET /api/auth/options` en `AuthEndpoints.Map`.

**Datos (T-14).** Migración `OidcSessions`:

- `RefreshToken.IdpSessionId` (`string?`, máx. 64) y `ReauthenticatedAt` (`DateTimeOffset?`). `IssueRefreshTokenAsync` los copia al rotar.
- `User.IdpDisabledAt` (`DateTimeOffset?`).
- Tabla `IdpUserDeletions` (`Id`, `KeycloakUserId` máx. 64, `EnqueuedAt`, `Attempts`, `NextAttemptAt`), en el patrón de la outbox `VoiceCleanups`.
- Solo columnas nulables y una tabla nueva (RNF-10).

**Admin API (T-15).**

- `Auth/Idp/IIdpAdminClient.cs` con `CreateUserAsync`, `FindByAttributeAsync`, `FindByEmailAsync`, `UpdateUserAsync`, `SetPasswordCredentialAsync`, `DeleteUserAsync`, `LogoutSessionAsync(sid)`, `LogoutUserAsync`, `ListUserSessionsAsync`, `ListUsersAsync(first, max)` y `SetRegistrationAllowedAsync`.
- `KeycloakAdminClient` con un `HttpClient` con nombre: token `client_credentials` cacheado hasta su caducidad, tope de tiempo por llamada y logs solo con IDs.
- `FakeIdpAdmin` en las pruebas.

**Flujo OIDC (T-16, T-17).**

- `services.AddAuthentication().AddOpenIdConnect("oidc", …)`, solo fuera de `Local`, sin esquema de cookie por defecto:
  - `ResponseType=code`, `UsePkce=true`, `ResponseMode=query` y `CallbackPath=/api/auth/oidc/callback`;
  - `MapInboundClaims=false`, `SaveTokens=false` y `GetClaimsFromUserInfoEndpoint=false`;
  - `TokenValidationParameters` con `ValidIssuer` = `Authority`, `ValidAudience` = `ClientId` y `ClockSkew` de 30 s;
  - `CorrelationCookie` y `NonceCookie` con `SameSite=Lax` y `Secure` según `Auth:CookieSecure`, y `Path=/api/auth/oidc`.
- `redirect_uri` fijo desde configuración (`Oidc:RedirectUri`, fijado en `ProtocolMessage.RedirectUri`): el gateway no reenvía el `Host` y la API no procesa `X-Forwarded-Host`, así que el manejador construiría una URL interna que Keycloak rechaza (`poc.md`, «Otros hallazgos», 2).
- PAR se mantiene, que es lo que .NET 10 hace por defecto con Keycloak, salvo que el usuario decida otra cosa en A-06. Las pruebas comprueban PKCE en la petición PAR.
- `SignInScheme`: el manejador exige uno aunque nunca inicie sesión. Hay que verificar si basta con JwtBearer o hace falta un esquema mínimo propio que no emita cookie (`poc.md`, «Otros hallazgos», 4).
- `OnRedirectToIdentityProvider` añade `prompt=create`, `max_age=0`, `kc_action=UPDATE_PASSWORD` y `ui_locales=es` según `AuthenticationProperties.Items`.
- `OnRemoteFailure` y `OnAccessDenied` redirigen a `/login?error=oidc` con `HandleResponse()`.
- `OnTicketReceived` delega en `Auth/Oidc/OidcCallback.cs` (RF-08, RF-09, RF-11), que termina con `HandleResponse()` y la redirección: no se inicia ninguna sesión de cookie del esquema.
- `Auth/Oidc/OidcEndpoints.cs`:
  - `GET /api/auth/oidc/start` valida `returnTo` (`Auth/Oidc/ReturnTo.cs`), consulta la invitación sin consumirla (`InviteEndpoints`, método nuevo `PeekAsync`) y localiza la familia para `reauth` y `update_password` (`FindActiveFamilyAsync`);
  - hace `Results.Challenge(props, ["oidc"])`;
  - grupo anónimo con la política `auth`.
- **Alta del perfil (RF-09)** en `Auth/Oidc/LocalProfile.cs`. Reutiliza el bloqueo consultivo (la constante `RegistrationLockKey` pasa a `internal`), `InviteEndpoints.ConsumeAsync`, `AnnounceJoinAsync`, `ValidationErrors.Name` y `UserManager.CreateAsync(user)` sin contraseña y `AddLoginAsync`.
- `AuthEndpoints.StartSessionAsync` gana un parámetro opcional `idpSessionId`.

**Segundo factor en el callback (T-58).**
- Siempre en `oidc`, sin opción de configuración (decisión 13):
  - `OnRedirectToIdentityProvider` añade `acr_values` (o `claims`) con el nivel 2;
  - `OidcCallback` exige `acr` de nivel 2 (o la señal que fije P14) en todos los propósitos y, si falta, redirige a `/login?error=mfa_required`.
- `FakeOidcProvider` emite `acr` de nivel 2 por defecto, con la opción de omitirlo o bajarlo para las pruebas negativas.
- La web añade el texto de `mfa_required` al mapa de errores (RF-17).

**Cierre de sesión (T-18).** `Logout` (`AuthEndpoints.cs:143-150`) lee `IdpSessionId` de la familia antes de revocar y llama a `LogoutSessionAsync`. `LogoutAll` (`AccountEndpoints.cs:136-149`) llama a `LogoutUserAsync` si hay vínculo. Ambos son de mejor esfuerzo, con tope de tiempo.

**Soporte de pruebas (T-19).**

- `Support/FakeOidcProvider.cs`: Kestrel en un puerto libre, con discovery, JWKS (RSA de 2048 bits generada en la prueba) y `/token`, que canjea un código registrado por la prueba con claims y nonce propios.
- `Support/OidcFlow.cs`: ejecuta `start`, lee `state` y `nonce` de la redirección, registra el código y llama al callback con las cookies de correlación.
- `ApiFactory.SignInAsync(User)` abre la sesión con `TokenService` y la cookie, y `CreateUserAsync` la usa. `LoginAsync` queda para las pruebas del login local.
- `EndpointMapTests` gana las filas nuevas.

**Pruebas (T-20).** `OidcTests.cs` y `AuthModeTests.cs` cubren RF-06 a RF-10, RNF-01 (estado, nonce, firma, `iss`, `aud`, redirección abierta y reutilización), RNF-03 (logs con `CaptureLoggerProvider`) y RNF-04 (la política `auth` en `start`).

## 3. Incremento 3: cuenta y reconciliación (T-22 a T-28)

- **Reautenticación (T-22).**
  - `TokenService.CreateAccessToken(user, reauthenticatedAt)` añade `rat`.
  - `RotateAsync` devuelve `ReauthenticatedAt` de la familia, y `Refresh` lo pasa al crear el token.
  - `Auth/RecentAuth.cs` comprueba el claim y responde 403 con `{reauth:true}`. Hace falta una sobrecarga de `ApiResults.Forbidden` con extensiones, como la de `Conflict` (`AccountEndpoints.cs:183-185`).
- **Cambio de contraseña (T-23)**, en `OidcCallback`: con `kc_action_status=success`, `UpdateSecurityStampAsync`, `RevokeAllAsync(userId, family)`, el cierre en Keycloak de las sesiones distintas del `sid` actual (`ListUserSessionsAsync` y `LogoutSessionAsync`), `DisconnectUserAsync` y la redirección con `?password=changed`.
- **Correo (T-24).** `ChangeEmail` (`AccountEndpoints.cs:69-98`) se bifurca por modo. En `oidc` sigue el orden de RF-13.
- **Borrado (T-25).**
  - `DeleteAccount` (`AccountEndpoints.cs:151-235`) se bifurca en la verificación: contraseña en `local` y `dual`, `RecentAuth` en `oidc`.
  - Dentro de la transacción, si hay vínculo, borra `UserLogins` y encola en `IdpUserDeletions`, en cualquier modo.
  - Tras el commit, intento inmediato.
  - `Auth/Idp/IdpDeletionService.cs` (servicio en segundo plano) reintenta con espera creciente y descarta pasados 7 días con un aviso.
- **Reconciliación (T-26).**
  - `Auth/Idp/IdpReconciliationService.cs` sigue RF-15, con su salvaguarda.
  - `SessionValidator` y `RotateAsync` rechazan `IdpDisabledAt`.
  - Se reutilizan `UpdateSecurityStampAsync`, `RevokeAllAsync` y `DisconnectUserAsync`.
- **Gestión de la MFA en la API (T-59).**
  - `Account/MfaEndpoints.cs` (nuevo), con `GET /api/me/mfa` y `DELETE /api/me/mfa/{credentialId}` (RF-26), sobre `IIdpAdminClient`, que gana `ListCredentialsAsync` y `DeleteCredentialAsync`.
  - El `DELETE` usa `RecentAuth`, la política `account` y el 409 del último factor, y después rota el stamp y revoca las demás sesiones.
  - `start` admite `action=configure_totp|webauthn_register|recovery_codes`, que se traducen a `kc_action`.
  - Pruebas en `MfaTests.cs` con las seis categorías.
- **Pruebas (T-27).** `OidcAccountTests.cs` (RF-11 a RF-14) y `IdpReconciliationTests.cs` (RF-15, con `Support/FixedTime.cs`).

## 4. Incremento 4: migración de cuentas (T-29 a T-32)

- **Análisis del hash (T-29).** `Auth/Idp/IdentityV3Hash.cs`: `TryParse(string base64) → (algorithm, iterations, salt, subkey)` y `ToKeycloakCredential()`, que produce `secretData` y `credentialData`. Las pruebas unitarias cubren SHA-512, SHA-256, v2, base64 inválido, longitudes truncadas y una sal vacía.
- **Subcomando (T-30).**
  - En `Program.cs`, antes de `WebApplication.CreateBuilder` (`Program.cs:27`), si `args[0] == "idp-migrate"` se ejecuta `Auth/Idp/IdpMigrationCommand.RunAsync(args)`. Usa un host genérico con la misma configuración, `DbContext` e `IIdpAdminClient`, y devuelve el código de salida.
  - Opciones de RF-16, incluida `--report-local-gaps`: usuarios sin `PasswordHash` local o con credencial en Keycloak posterior al corte (según `createdDate` de la credencial en la Admin API).
  - Sin correos ni hashes en la salida.
- **Subcomandos de administración (T-60).** `Auth/Idp/IdpAdminCommand.cs` (`idp-admin mfa-reset <userId>`, RF-27), despachado como `idp-migrate` antes de `WebApplication.CreateBuilder`.
- **Cierre de todas las sesiones en el corte (T-64).** `idp-admin revoke-all-sessions --yes` en el mismo archivo:
  - rota el `SecurityStamp` de todos los usuarios activos y revoca todas las familias de refresh, con operaciones masivas por lotes;
  - como es un proceso aparte, no puede desconectar SignalR por sí mismo: se ejecuta **antes** del `up -d api` del corte, y el reinicio de la API cierra todas las conexiones del hub. Si se ejecutara con la API en marcha, la reconciliación de stamps (`GroupReconciliationService`, cada `Presence:ReconcileSeconds`) cerraría las que queden;
  - informa solo con totales y es idempotente;
  - va como paso obligatorio del corte (RF-20, decisión 14), y el ensayo de T-43 lo comprueba. `--verify` de `idp-migrate` añade el recuento de MFA (D-42).
- **Prueba real (T-31).** `KeycloakRealTests.cs` con Testcontainers (imagen oficial fijada y un realm de prueba con contraseña directa habilitada **solo** en ese realm):
  - importa un usuario con un hash de `PasswordHasher<User>` y entra;
  - repite con SHA-256;
  - con la contraseña incorrecta falla;
  - los vectores de RF-05 dan el mismo resultado;
  - `idp-migrate` contra ese Keycloak es idempotente y `--verify` da 0 huecos.

## 5. Incremento 5: web y e2e (T-33 a T-38)

- **Opciones y entrada (T-33).**
  - `api/client.ts` gana `authApi.options()`.
  - `auth/AuthContext.tsx` expone `mode`, con reintento y error.
  - `pages/AuthPages.tsx`: `LoginPage`, `RegisterForm` e `InvitePage` tienen una rama `oidc` (RF-17) que navega con `window.location.assign`. Se añade `auth/oidc.ts` con `startUrl({…})` y el mapa de errores.
- **Configuración (T-34).**
  - `account/AccountSection.tsx`: el botón «Cambiar contraseña» y el correo con `ReauthGate`.
  - `account/DangerZoneSection.tsx`: sin contraseña en `oidc`.
  - `account/ReauthGate.tsx` lee `rat` del access token con un helper junto a `tokenExpiry` (`api/session.ts:87-97`).
  - `accountApi.changeEmail` y `deleteAccount` omiten la contraseña en `oidc`.
- **Vitest (T-35).** Pruebas de `AuthPages.test.tsx` por modo, `oidc.test.ts` (URL y errores), `ReauthGate` y las secciones en `oidc`. Las existentes siguen verdes en `local`.
- **Sección «Seguridad» (T-61).**
  - `src/account/SecuritySection.tsx` y la ruta `/settings/security` (solo en `oidc`), con `accountApi.mfa()` y `deleteMfa(id)`.
  - Los botones navegan a `start?action=…` y el de passkey se oculta en el escritorio si T-55 no pasó (`isDesktop()`).
  - Pruebas de Vitest.
- **e2e de MFA (T-62).**
  - Generador TOTP en `e2e/support.ts` (RFC 6238 con `node:crypto`), que lee el secreto del modo manual del alta.
  - Autenticador virtual de Chromium por CDP para las passkeys.
  - `e2e/mfa.spec.ts`: alta de TOTP en la primera entrada (con la MFA obligatoria en el stack de pruebas), entrada con TOTP, código erróneo, código de recuperación, alta de passkey y entrada con ella, quitar un factor con reautenticación y `mfa-reset`.
- **e2e (T-36, T-37).**
  - `e2e/support.ts` gana `registrarConKeycloak` y `entrarConKeycloak`, que completan el tema.
  - `global-setup.ts` crea el usuario base por el tema cuando el modo es `oidc` (consulta `/api/auth/options`).
  - `sesion.spec.ts` y `perfil.spec.ts` se adaptan.
  - `e2e/keycloak.spec.ts` es nueva y cubre:
    - registro con invitación;
    - `invite_required`;
    - el indicador de fortaleza en el registro del tema;
    - cambio de contraseña y entrada con la nueva;
    - reautenticación para el correo y el borrado;
    - cierre de sesión que obliga a introducir la contraseña de nuevo.
  - El README documenta `AUTH_MODE=oidc` para las e2e.

## 5B. Incremento 5B: registro cerrado (T-65 a T-70)

Decisión 18 del usuario: solo crea cuenta quien tiene una invitación validada por la app. Va antes del incremento 6, porque el corte no debe hacerse con el registro de Keycloak abierto. Depende de los incrementos 2 (callback y perfil local), 4 (`KeycloakEmailRules` y el cliente de la Admin API) y 5 (formularios de la web). Las tareas van numeradas al final (T-65 a T-70) para no renumerar el resto.

**Hechos que condicionan el diseño**

- El realm tiene hoy `registrationAllowed: true` (`infra/keycloak/realm-cotorra.json:11`).
- La cuenta de servicio crea usuarios por la Admin API (`IIdpAdminClient.CreateUserAsync` y `CreateMigratedUserAsync`, `Auth/Idp/IIdpAdminClient.cs:39-46`), pero no puede cambiar el realm (403, `tasks.md`, notas del incremento 4).
- `LocalProfile.EnsureAsync` (`Auth/Oidc/LocalProfile.cs`) ya tiene el patrón del alta: bloqueo consultivo, primer usuario, `ConsumeAsync`, conflicto por correo y vínculo.
- `/register` en `oidc` solo pide el código y sigue al registro de Keycloak (`web/src/pages/AuthPages.tsx`, `OidcRegisterForm`).
- El formulario de registro del modo `local`, con `PasswordField`, ya existe en la web.
- No hay SMTP ni verificación de correo, y la MFA es obligatoria en la primera entrada (flujo de nivel 2, RF-23).

**Alternativas comparadas**

| | A. La API crea el usuario con la contraseña del formulario de la app | B. La API lo crea sin contraseña y Keycloak la pide con una acción requerida | C. Autenticador propio en Keycloak que exige el código |
|---|---|---|---|
| Viabilidad sin SMTP | Sí | **No**: el invitado no tiene con qué entrar la primera vez. Los enlaces de acción solo se envían por correo, y mostrar una contraseña temporal en pantalla la expone | Sí |
| Enumeración y pre-registro | Sin invitación, 403 antes de mirar el correo | — | Depende de validar el código antes que el correo en el formulario de Keycloak; hay que demostrarlo |
| Contraseña en claro en la API | Sí, en memoria y sin registrar (como el modo `local` de hoy) | No | No |
| Consumo de la invitación | En la misma transacción y con el mismo bloqueo que hoy | — | Llamada de Keycloak a la API, con una carrera entre crear el usuario y gastar la invitación |
| Política e indicador del sprint 007 | `PasswordField` de la app, ya probado, y Keycloak la vuelve a aplicar | — | La página de registro del tema, que ya lo tiene |
| CSP y accesibilidad | Sin cambios: formulario de la app ya revisado | — | Sin cambios en CSP; la página del tema ya es accesible |
| Trabajo y pruebas | Un endpoint en .NET, sus pruebas con `FakeIdpAdmin` y `KeycloakRealTests`, y la web | — | Código Java (SPI) en el JAR, pruebas Java o de integración y un endpoint interno con secreto en la API |
| Experiencia | Escribe la contraseña dos veces (al crear y en la primera entrada); `login_hint` ahorra el correo | — | Un solo formulario en Keycloak |

**Recomendación: A.** Es la única que cierra la enumeración y el pre-registro sin código Java ni llamadas de Keycloak a la API, y reutiliza el alta local y el formulario ya probados. Su coste, la contraseña en claro en la API, ya existía en el modo `local` y se acota con las reglas de RF-29. Aprobada por el usuario (decisión 19, P-01).

**Diseño (con A)**

- **Realm (T-65).** `registrationAllowed: false`. Guía para cerrar un realm ya importado: consola por túnel SSH o volver a importarlo (P11).
- **API (T-66).**
  - `Auth/Oidc/OidcRegisterEndpoint.cs` (`POST /api/auth/oidc/register`, solo en `oidc`, política `auth`) sigue el orden de RF-29.
  - Lógica compartida con `LocalProfile`: se extrae lo común sin cambiar su comportamiento.
  - `IIdpAdminClient.CreateUserWithPasswordAsync(email, displayName, localUserId, password)`, con `credentials: [{type: password, temporary: false}]` y errores tipados (400 de política, 400 de correo, 409). Sin la contraseña en logs ni excepciones.
  - Borrado compensatorio si el commit falla.
  - `intent=register` en `start` deja de añadir `prompt=create`.
- **Pruebas de la API (T-67).** `OidcRegisterTests.cs` (seis categorías, `CaptureLoggerProvider`, concurrencia con una invitación de un uso) y un caso en `KeycloakRealTests` (crear con contraseña y entrar con alta de TOTP; registro de Keycloak no disponible).
- **Web (T-68).**
  - `OidcRegisterForm` pasa a ser el formulario completo (reutiliza el del modo `local`, con `PasswordField` y la repetición) y llama a `authApi.oidcRegister`.
  - Con 201, `goTo(startUrl({returnTo, loginHint}))`.
  - `/invite/:code` usa el mismo formulario con el código relleno.
  - Vitest y e2e (`keycloak.spec.ts`: registro en la app y primera entrada con TOTP; sin invitación, 403 y nada creado; la página de registro de Keycloak no está disponible).
- **Limpieza (T-69, aprobada en P-04).** Quitar `idp-migrate --registration` y su mención en la guía.
- **Revisión (T-70).**

## 6. Incremento 6: producción y documentación (T-39 a T-45)

Decisión 18: consola de Keycloak solo por túnel SSH, plazos de D-14 confirmados y prueba manual del escritorio antes del corte.


- **Compose de producción (T-39).**
  - Servicios `keycloak-db-init` y `keycloak` (con `mem_limit: 1g`, heap de 768 MB, `x-logging`, healthcheck, `127.0.0.1:8090:8080`, `KC_HOSTNAME=https://${APP_DOMAIN}/idp`, `KC_PROXY_TRUSTED_ADDRESSES=172.29.240.3`, y el mismo `KC_LOG_LEVEL` que en local para que no se registren correos, RNF-03).
  - API: `Auth__Mode: ${AUTH_MODE:-local}`, `Oidc__*` e `IdpAdmin__*`, con **`Oidc__DeleteOrphans: "true"` fijo en producción** (decisión 20; el valor por defecto del código sigue en `false` para local).
  - Gateway: la dirección del cluster `keycloak`.
  - `infra/env.prod.example` con las variables nuevas.
- **Caddy (T-40).**
  - `@idpblocked path /idp/admin /idp/admin/* /idp/realms/master /idp/realms/master/*` responde 404.
  - `@idp path /idp /idp/*` va en un `handle` con su CSP (RNF-02) y `reverse_proxy gateway:8080 { header_down -Content-Security-Policy }`.
  - La CSP de la app pasa a un matcher `@app not path /idp /idp/*`.
  - El orden coloca `/idp` antes de la SPA.
  - Se documenta en `infra/PRODUCCION.md` («Content-Security-Policy y Permissions-Policy»).
- **Copias (T-41).** `backup.sh`, `restore.sh` y, si hace falta, `backup-common.sh` según RF-19.
- **Guía (T-42).** `infra/PRODUCCION.md` gana:
  - la sección «Keycloak»: variables, primer arranque e importación del realm (incluido cerrar el registro de un realm ya importado), actualizaciones de versión, consumo y alternativa con subdominio;
  - **administración solo por túnel SSH** (decisión 18):
    - el puerto `127.0.0.1:8090` del VPS no se publica, y Caddy responde 404 a `/idp/admin` y a `/idp/realms/master`;
    - el acceso es `ssh -L 8090:127.0.0.1:8090 <usuario>@<vps>` y la consola se abre en `http://127.0.0.1:8090/idp/admin/`;
    - el administrador usa MFA (D-40);
    - se cierra el túnel al terminar;
  - la sección «Transición a Keycloak y vuelta atrás» (RF-20);
  - la actualización de las secciones de copias, CSP y comprobaciones.
- **MFA en producción (T-63).**
  - CSP de `/idp` con `img-src 'self' data:` (T-40).
  - `KC_*` del RP ID desde `APP_DOMAIN` en el compose de producción.
  - En la guía:
    - NTP;
    - MFA del realm `master` y sustitución del administrador inicial (D-40);
    - procedimiento de `mfa-reset` con verificación de identidad fuera de banda;
    - aviso a los usuarios antes del corte;
    - fase `dual` de 24 h como máximo, `revoke-all-sessions` en el corte y ventana de reversión de 7 días (D-14, confirmada por la decisión 18);
    - advertencia sobre el RP ID (RNF-13).
- **Guía de la prueba manual del escritorio (T-71).** Puntos nuevos en `desktop/README.md` («Lista de comprobación manual») con los pasos de RF-30, el aviso de que un portable de verdad exige HTTPS y la opción elegida en P-05 (`npm run dev` en `desktop/` contra el stack local, decisión 19). El usuario la ejecuta antes del corte y anota el resultado en T-55. Los agentes no ejecutan la app.
- **Ensayo (T-43).** Stack local con usuarios ficticios sembrados por la API en modo `local`: transición completa, reversión y medidas de RNF-05 y RNF-06. La parte del escritorio no la hacen los agentes: es la prueba manual de T-71.
- **Documentación (T-44).**
  - `README.md`: modos, flujo OIDC, endpoints nuevos, `rat` y e2e.
  - `AGENTS.md`: línea de estado y comandos (`npm run build:idp-theme`, Java y Maven).
  - `plan-arquitectura-y-fases.md`: la línea 37 y el sprint.
  - `desktop/README.md`: el inicio de sesión ocurre en `/idp`, dentro de la ventana.
- **Verificación global y revisión final (T-45).**

## 7. Incremento 7: retirada del modo local (T-46 a T-48, condicionado)

Solo tras la ventana de reversión y con la aprobación del usuario registrada en `tasks.md`:

- una migración pone `PasswordHash` a nulo;
- se eliminan el modo `local`, `dual`, `Register` y `Login` por contraseña, `CurrentPassword`, las ramas web de `local` y las pruebas asociadas;
- se actualiza la documentación.

## Archivos afectados por la MFA

- API: `Account/MfaEndpoints.cs`, `Auth/Idp/IdpAdminCommand.cs` (nuevos), `Auth/Oidc/OidcCallback.cs`, `Auth/Oidc/OidcEndpoints.cs`, `Auth/Idp/IIdpAdminClient.cs`, `Auth/Idp/KeycloakAdminClient.cs`, `Common/Options.cs` y `Program.cs`. Pruebas: `MfaTests.cs`, `IdpAdminCommandTests.cs` y `Support/FakeOidcProvider.cs` (`acr`).
- Web: `src/account/SecuritySection.tsx` (nuevo), `src/App.tsx`, `src/pages/UserSettingsPage.tsx`, `src/api/client.ts`, `src/auth/oidc.ts` y las páginas de MFA en `idp-theme/src/`. e2e: `support.ts` y `mfa.spec.ts` (nuevo).
- Infra y documentación: `infra/keycloak/realm-cotorra.json`, los dos compose, `infra/Caddyfile` (CSP de `/idp`), `infra/PRODUCCION.md` y `poc.md` (ampliación de T-54).

## Archivos afectados

- **`api/src/SomosCotorra.Api/`**
  - Existentes: `Program.cs`, `Common/Options.cs`, `Common/ApiResults.cs`, `Auth/User.cs`, `Auth/TokenService.cs`, `Auth/SessionValidator.cs`, `Auth/AuthEndpoints.cs`, `Account/AccountEndpoints.cs`, `Invites/InviteEndpoints.cs` (`PeekAsync`), `Data/SomosCotorraDbContext.cs` y `Data/Migrations/*OidcSessions*`.
  - Nuevos: `Auth/AuthModeFilter.cs`, `Auth/RecentAuth.cs`, `Auth/Oidc/{OidcEndpoints,OidcCallback,LocalProfile,ReturnTo}.cs` y `Auth/Idp/{IIdpAdminClient,KeycloakAdminClient,IdpDeletionService,IdpReconciliationService,IdentityV3Hash,IdpMigrationCommand}.cs`.
  - `SomosCotorra.Api.csproj`: el paquete OIDC.
- **`api/tests/SomosCotorra.Api.Tests/`**
  - Existentes: `Support/ApiFactory.cs`, `EndpointMapTests.cs` y `PasswordPolicyTests.cs`.
  - Nuevos: `Support/{FakeOidcProvider,OidcFlow,FakeIdpAdmin}.cs`, `OidcTests.cs`, `AuthModeTests.cs`, `OidcAccountTests.cs`, `IdpReconciliationTests.cs`, `IdentityV3HashTests.cs` y `KeycloakRealTests.cs`.
- **`api/src/SomosCotorra.Gateway/`:** `appsettings.json`, `Program.cs` (política `idp-login`) y sus opciones. Pruebas: `RoutingTests` y `RateLimitingTests`.
- **`web/`**
  - Configuración: `package.json` (`keycloakify` y `build:idp-theme`), `package-lock.json`, `vite.config.ts`, `idp-theme/vite.config.ts` y `tsconfig`/ESLint.
  - Tema: `idp-theme/**` (nuevo).
  - Rediseño: `src/components/AuthLayout.tsx`, `src/components/PasswordInput.tsx` (nuevos, con sus pruebas), `src/components/PasswordField.tsx` (compone `PasswordInput`), `src/styles.css` (sección 1 con los `@font-face` y `--font-auth`, y sección 4), `package.json` y `package-lock.json` (`@fontsource-variable/instrument-sans` 5.3.1), `src/assets/fonts/OFL-InstrumentSans.txt` (nuevo), `src/assets/fonts/README.md`, `e2e/acceso.spec.ts` (nuevo), y ajustes en `e2e/sesion.spec.ts`, `e2e/perfil.spec.ts` y `e2e/capturas.spec.ts`.
  - `src/components/passwordPolicy.vectors.json` (nuevo) y `passwordPolicy.test.ts`.
  - `src/pages/AuthPages.tsx` y sus pruebas, `src/auth/{AuthContext.tsx,oidc.ts}`, `src/api/{client,session}.ts` y `src/account/{AccountSection,DangerZoneSection,ReauthGate}.tsx`.
  - e2e: `global-setup.ts`, `support.ts`, `sesion.spec.ts`, `perfil.spec.ts` y `keycloak.spec.ts` (nuevo).
- **`infra/`:** `keycloak.Dockerfile` y su `.dockerignore`, `keycloak/{realm-cotorra.json,init-db.sh}`, `docker-compose.yml`, `docker-compose.prod.yml`, `.env.example`, `env.prod.example`, `Caddyfile`, `backup.sh`, `restore.sh`, `backup-common.sh` (si procede) y `PRODUCCION.md`. **No** cambia `deploy.sh`.
- **CI:** `.github/workflows/ci.yml`.
- **Documentación:** `README.md`, `AGENTS.md`, `plan-arquitectura-y-fases.md`, `desktop/README.md` y `.claude/plans/008-integracion-keycloak/poc.md` (nuevo, informe de la PdC).

## Riesgos y mitigación

- **Keycloak no acepta el hash importado (P4).** Es el riesgo principal con usuarios reales. Se valida primero, en la PdC. Si falla, hay dos alternativas de D-13, y el usuario elige antes del incremento 4. En cualquier caso, `--verify` impide el corte mientras quede alguien sin credencial.
- **Incompatibilidad entre Keycloakify y Keycloak (P1).** Las versiones se fijan tras la PdC y una actualización de Keycloak exige volver a pasar el job `idp-theme` y `KeycloakRealTests`.
- **XSS en `/idp` con el mismo origen.** Está descrito en RNF-02, con sus mitigaciones. La alternativa con subdominio exige publicar antes una versión del escritorio (D-01), y queda documentada.
- **Semántica Unicode de la política.** D-04 (`regexPattern` ASCII) y la tabla de vectores compartida, probada en Vitest, en Identity y en Keycloak.
- **Reconciliación que expulsa a todos por un fallo de Keycloak.** La salvaguarda de RF-15 (listado vacío o más del 10 % ausente: no se actúa) y una prueba específica.
- **Borrado de usuarios reales como «huérfanos».**
  - El código deja `DeleteOrphans=false` por defecto, y producción lo fija a `true` (decisión 20).
  - Lo acotan la gracia de 24 h, la salvaguarda de RF-15 (listado vacío o más del 10 % ausente: no se actúa) y que sin ningún vínculo local nunca se borra.
  - Tras el corte, comprobar que `idp-migrate --verify` da 0 huecos antes de que pasen las 24 h.
- **Registros directos en Keycloak durante `dual`** que chocarían con la migración. `idp-migrate --registration off` hasta el corte. Los conflictos se notifican y nunca se vinculan por correo.
- **La Admin API caída.** El cierre de sesión es de mejor esfuerzo, con la sesión SSO corta. El borrado usa la outbox. El cambio de correo devuelve error sin tocar el correo local. La reconciliación no actúa.
- **Desfase del correo entre Keycloak y la copia local.** Se sincroniza en cada entrada (RF-08) y el orden de escritura está definido (RF-13).
- **Memoria del VPS y tiempo de construcción.** `mem_limit` y heap acotados, con medidas en la PdC (P10) y en el ensayo. Si construir en el VPS no cabe en `--wait-timeout 600` (`deploy.sh:146`), se documenta un primer despliegue manual con `docker compose build keycloak` previo, porque `deploy.sh` no se toca.
- **La copia previa de `deploy.sh` no incluye Keycloak** en el primer despliegue (usa el `backup.sh` antiguo, `deploy.sh:122`). En ese momento Keycloak está vacío, así que no se pierde nada. Las siguientes ya lo incluyen.
- **Correos en los logs de Keycloak.** No hay listeners de eventos (D-20), pero la PdC P12 encontró correos en los `WARN` de `UserResource` y `UsersResource` con el nivel por defecto. `KC_LOG_LEVEL` en ambos compose (T-05 y T-39) los silencia. La guía deja como comprobación repetirlo al actualizar Keycloak.
- **Enumeración y pre-registro con el registro abierto** (A-01). Pendiente de la decisión del usuario; hasta entonces, el corte no debe abrir el registro de Keycloak.
- **Correos que Keycloak rechaza** (sospecha sin verificar). `idp-migrate --dry-run` los lista como «requiere alternativa» antes del corte (RF-16).
- **Claves de Data Protection efímeras en la API.** Solo protegen el estado OIDC, que dura minutos: si la API se reinicia en mitad de un inicio de sesión, el usuario tiene que repetirlo. Se acepta y se documenta.
- **Impacto en unas 317 llamadas de pruebas.** Se concentra en `ApiFactory` (`SignInAsync`), sin cambiar las firmas que usan los 27 archivos.
- **e2e más lentas** por el formulario real del tema. Se acepta: es el contrato que importa validar.
- **El rediseño rompe selectores de las e2e:** el encabezado «Iniciar sesión» y `getByLabel("Contraseña")`, que con el ojo del login se vuelve ambiguo. Se ajustan en T-52, con la lista de líneas en «Hechos».
- **Las páginas por defecto de Keycloakify se ven sin estilo** con `doUseDefaultCss=false`. Se revisan en T-09; si hace falta, se añaden unas reglas mínimas para las clases `kc*`, o se tematiza también esa página.
- **El panel decorativo pesa o distrae:** es solo HTML y CSS, sin temporizadores ni imágenes, se oculta en pantallas estrechas y respeta el movimiento reducido.
- **Soporte de MFA y passkeys en Keycloak 26.8.2 sin verificar.** T-54 lo comprueba antes del incremento 1. Si los códigos de recuperación o WebAuthn estuvieran en vista previa o fallaran, se consulta al usuario: TOTP no depende de ellos.
- **Passkeys en el escritorio sin verificar.** Lo decide T-55, una prueba manual del usuario. Si falla, en el escritorio se ofrece solo TOTP, sin publicar otra versión.
- **Entrada sin MFA durante `dual` y en la vuelta atrás.** Se acota con la fase `dual` de 24 h como máximo y la ventana de reversión de 7 días (D-14, valores propuestos). Volver atrás es una decisión explícita del usuario.
- **Todos tienen que volver a entrar y dar de alta TOTP el mismo día** por el cierre de sesiones (T-64). Lo mitigan el aviso previo, las pantallas guiadas del tema y `mfa-reset`.
- **Pérdida masiva de dispositivos o desfase del reloj.** Los mitigan los códigos de recuperación, `mfa-reset` y NTP (RNF-13).
- **Cambiar el dominio o el RP ID invalida las passkeys** (RNF-13). Quedan TOTP y los códigos.
- **Fuente nueva:**
  - peso: dos `woff2` variables (30 092 y 11 144 bytes) del paquete npm, que solo se descargan en las pantallas de acceso y según los rangos Unicode;
  - versión: fijada en 5.3.1; una actualización del paquete cambia la fuente, así que debe revisarse;
  - salto de tipografía: con `font-display: swap`, la primera visita puede pintar un instante con la fuente de respaldo;
  - licencia: OFL 1.1, que se incluye en el repositorio.
  
  Si el peso medido fuera desproporcionado, se consulta al usuario antes de seguir.
- **Desplazamiento del formulario en la ventana mínima del escritorio (900×600):** RNF-12 y las capturas de T-52 lo comprueban.
- **`prompt=create`, `kc_action_status` o `auth_time` se comportan distinto según la versión (P7).** Si la PdC lo detecta, se ajusta: por ejemplo, el registro iría al endpoint `/registrations` de Keycloak.

- **Registro cerrado (5B):**
  - contraseña en claro en la API: solo en memoria, sin logs ni excepciones, y `KC_LOG_LEVEL` en Keycloak; una prueba con `CaptureLoggerProvider` lo comprueba;
  - usuario creado en Keycloak sin perfil local si el commit falla: borrado compensatorio y la reconciliación (RF-15) como red;
  - quien tenga una invitación válida puede comprobar un correo o registrar uno que no es suyo: riesgo residual **aceptado por el usuario** (decisión 20), igual que hoy.

## Verificación

- API: `dotnet build api/SomosCotorra.slnx` y `dotnet test api/SomosCotorra.slnx` (con Docker; incluye `KeycloakRealTests` y las pruebas del gateway).
- En `web/`: `npm ci`, `npm run build`, `npm run lint`, `npm test` y `npm run build:idp-theme` (requiere Java y Maven, o construir en Docker).
- e2e: `docker compose -f infra/docker-compose.yml up -d --build` con `AUTH_MODE=oidc`, `AUTH_COOKIE_SECURE=false` y `RATE_LIMITING_ENABLED=false` en `infra/.env` (solo en local, nunca en producción), y después `npm run test:e2e`.
- `docker build -f infra/keycloak.Dockerfile .` y `docker compose -f infra/docker-compose.prod.yml config` sin secretos literales.
- `node .githooks/scan-leaks.mjs --all`.
- Rediseño: `e2e/acceso.spec.ts` (tamaños y movimiento reducido) y una revisión visual de las pantallas de la app y del tema frente al diseño de referencia.
- Ensayo de transición y reversión (T-43), con `docker stats`, y comprobación con el portable del escritorio sin inyectar teclas ni abrir el navegador del usuario.

## Orden de entrega

Diez incrementos. Cada uno termina con build, pruebas y la revisión del `supervisor`. Como máximo hay dos vueltas de cambios antes de consultar al usuario.

1. (0) Prueba de concepto. **Puerta:** visto bueno del usuario y, si P4 falla, la elección de la alternativa de migración.
   - (R) Rediseño del acceso en la app. Es independiente de Keycloak: va en paralelo a la PdC o justo después, y se puede publicar en modo `local`. Debe estar hecho antes del incremento 1, porque el tema usa `AuthLayout`.

Estado: los incrementos R y 0 a 5 están hechos. El incremento 5B tiene sus decisiones cerradas (decisión 19) y está en curso.
2. (1) Keycloak local, realm y tema.
3. (2) API: modos, OIDC y perfil local.
4. (3) API: cuenta y reconciliación.
5. (4) Migración de cuentas.
6. (5) Web y e2e.
   - (5B) Registro cerrado (decisión 18), antes del 6.
7. (6) Producción y documentación. El corte en producción lo ejecuta el usuario siguiendo la guía; los agentes no tocan el VPS.

MFA dentro de ese orden:
- T-54 (PdC) antes de la puerta T-04;
- T-55 (escritorio, manual) cuando el usuario pueda, sin bloquear nada salvo las passkeys en el escritorio;
- realm y tema en el incremento 1 (T-56, T-57);
- `acr` en el 2 (T-58);
- gestión en la API en el 3 (T-59);
- subcomandos de administración en el 4 (T-60);
- sección «Seguridad» y e2e en el 5 (T-61, T-62);
- producción en el 6 (T-63).
8. (7) Retirada del modo local: solo con la aprobación del usuario y pasada la ventana de reversión.

Los comandos de commit se entregan al final de cada incremento, en Conventional Commits y sin atribución a IA. Commit y push los hace el usuario.
