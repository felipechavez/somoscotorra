# Integración de Keycloak: tareas

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [plan.md](plan.md)

Estado: el incremento R está hecho y revisado (T-49 a T-53; supervisor: APROBADO). El resto está sin implementar. El incremento 0 (prueba de concepto) es una puerta: no se empieza el incremento 1 sin el visto bueno del usuario. El incremento R (rediseño del acceso, T-49 a T-53, numeradas al final para no renumerar) no depende de la puerta y debe estar hecho antes del incremento 1.

Decisiones del usuario sobre el rediseño (decisiones 7 a 10 de [intent.md](intent.md)): Instrument Sans autoalojada, panel animado, los titulares de D-29 y el botón «Entrar» en `/login` con `oidc`.

El usuario aprobó implementar el incremento R, instalar `@fontsource-variable/instrument-sans` en `web/` y añadir `design/` a `.gitignore`. El resto de incrementos sigue pendiente de aprobación.

Notas del incremento R:

- Panel decorativo: a petición posterior del usuario («haz que parezca mas real pero sin perder las animaciones») se rehízo en `fa788d0`, y el usuario lo aceptó tal cual («esta bien como esta»). Las tarjetas reutilizan las clases de la sala de voz y del chat reales:
  - sin cronómetro ni etiqueta «VOZ» (la app no los muestra);
  - «Tú» pasa a «Dani (tú)»;
  - los avatares usan `--avatar`, sin tonos propios;
  - los participantes van en lista con estado y barras, y el nombre no cambia de color con el turno;
  - se añade un compositor inerte.
  Ya está reflejado en D-25 (intent.md), RF-22 y plan.md.
- Instrument Sans es la dependencia npm `@fontsource-variable/instrument-sans` 5.3.1, aprobada por el usuario, referenciada desde `styles.css` sin copiar los `woff2` a `web/src/assets/fonts/` (ahí quedan la licencia y la anotación en el README). Ya está reflejado en D-26, RNF-08, RNF-11 y T-50.
- Además de `sesion.spec.ts`, se ajustaron `perfil.spec.ts` (`exact: true`) y `capturas.spec.ts` (titulares).
- T-52: `npm run build`, `npm run lint`, `npm test` y `acceso.spec.ts` en verde, este último contra el build con la CSP de `infra/Caddyfile` y sin API. La e2e completa con la API pasó 84 de 84 en la verificación del supervisor. En dos ejecuciones previas dio 83 de 84, con un fallo de `voz.spec.ts` distinto cada vez (`:255` y `:233`), que pasaba al repetirlo aislado.
- T-53, revisión del supervisor: **APROBADO**.
  - Verificado: e2e completa 84/84; `acceso.spec.ts` 10/10 con la CSP del Caddyfile; `/login` y `/register` sin violaciones de CSP con la imagen de Caddy.
  - Observación: los fallos intermitentes de `voz.spec.ts:233` y `:255` ya ocurrían con la web anterior (`08dd995`); no los causa el rediseño.
  - Observación: no se verificó la app de escritorio Tauri ni un lector de pantalla real.
  - Observación: el texto decorativo del compositor tiene un contraste de 4,18:1 (`web/src/styles.css:260`). Está exento por ser decoración (`aria-hidden`).

Rutas de la API relativas a `api/src/SomosCotorra.Api/`, las de pruebas de la API a `api/tests/SomosCotorra.Api.Tests/` y las de la web a `web/`, salvo que se indique otra cosa. Verificación común:

- API: `dotnet build api/SomosCotorra.slnx` y `dotnet test api/SomosCotorra.slnx` (con Docker).
- Web: `npm run build`, `npm run lint`, `npm test` y, desde el incremento 1, `npm run build:idp-theme`.
- Siempre: `node .githooks/scan-leaks.mjs --all`.

Los mensajes de commit siguen Conventional Commits y no llevan atribución a IA; los ejecuta el usuario.

## 0. Prueba de concepto

- [ ] **T-01** Entorno local de Keycloak para la PdC.
  - Requisitos: RF-01 (P1, P10, P11), RF-02.
  - Archivos: `infra/keycloak.Dockerfile` y su `.dockerignore`, `infra/keycloak/init-db.sh`, `infra/keycloak/realm-cotorra.json` (borrador), `infra/docker-compose.yml`, `infra/.env.example`; esqueleto mínimo de `web/idp-theme/` y `web/vite.idp.config.ts`.
  - Dependencias: ninguna. Java y Maven no están instalados: el JAR se construye en Docker, o se instalan con aprobación del usuario.
  - Hecho cuando: `keycloak` arranca sano detrás de Vite y del gateway en `http://localhost:5173/idp`, carga el JAR del tema y se miden la RAM y el tiempo de arranque.
- [ ] **T-02** Flujos OIDC con una app mínima desechable, fuera del repositorio (directorio temporal).
  - Requisitos: RF-01 (P2, P3, P6, P7, P8, P11).
  - Archivos: ninguno del repositorio.
  - Dependencias: T-01.
  - Hecho cuando: hay evidencias del `iss` público con canal trasero interno, la CSP mínima del tema, `displayName` en el registro y en el id_token, `prompt=create`, `kc_action=UPDATE_PASSWORD` con `kc_action_status`, `max_age=0` con `auth_time`, las cookies `Lax`/`Strict` en la cadena de redirecciones y el escritorio portable dentro de su ventana (sin inyectar teclas ni abrir el navegador del usuario).
- [ ] **T-03** Importación de hashes, política y Admin API con scripts desechables fuera del repositorio.
  - Requisitos: RF-01 (P4, P5, P9, P12), RF-05.
  - Archivos: ninguno del repositorio.
  - Dependencias: T-01.
  - Hecho cuando:
    - hay evidencia de login con hashes de `PasswordHasher<User>` (SHA-512) y SHA-256 importados (y rechazo con otra contraseña);
    - `regexPattern` coincide con la tabla de vectores y su mensaje se puede personalizar;
    - funcionan las operaciones de la Admin API (crear con credencial, correo, sesión por `sid`, cierre de todas y borrado);
    - los logs no tienen correos.
- [ ] **T-04** Informe `poc.md`, revisión del `supervisor` y puerta de decisión del usuario.
  - Requisitos: RF-01.
  - Archivos: `.claude/plans/008-integracion-keycloak/poc.md` (nuevo).
  - Dependencias: T-01 a T-03.
  - Hecho cuando:
    - `poc.md` responde a P1-P12 con versiones exactas y evidencias, sin secretos;
    - el `supervisor` lo revisa;
    - el usuario da el visto bueno y, si P4 falla, elige la alternativa (a) o (b) de D-13;
    - las versiones de Keycloak y Keycloakify quedan fijadas.

## R. Rediseño del acceso en la app

- [x] **T-49** `AuthLayout` y `PasswordInput`.
  - Requisitos: RF-22, RNF-11, RNF-12.
  - Archivos: `web/src/components/AuthLayout.tsx`, `web/src/components/PasswordInput.tsx` (nuevos), `web/src/components/PasswordField.tsx` (compone `PasswordInput` sin cambiar su DOM).
  - Dependencias: ninguna. No depende de la PdC.
  - Hecho cuando:
    - `AuthLayout` pinta el isotipo (`/images/cotorra-isotipo-128.png`) a 36 px, «Cotorra», un único `h1`, el subtítulo, el contenido y el pie «© {año} Cotorra» sin enlaces;
    - `AuthPreview` es `aria-hidden` y no tiene enfocables, `setInterval` ni datos reales;
    - ninguno de los componentes depende de React Router, la API ni el contexto de autenticación;
    - no hay `style=`.
- [x] **T-50** Fuente Instrument Sans autoalojada y estilos del acceso.
  - Requisitos: RF-22, RNF-08, RNF-11, RNF-12.
  - Archivos: `web/package.json` y `web/package-lock.json` (`@fontsource-variable/instrument-sans` 5.3.1), `web/src/assets/fonts/OFL-InstrumentSans.txt` (nuevo), `web/src/assets/fonts/README.md`, `web/src/styles.css` (sección 1, con los `@font-face` y `--font-auth`; sección 4 «Autenticación», antes en `:182-187`; bloque de `prefers-reduced-motion`).
  - Dependencias: T-49. La dependencia npm la aprobó el usuario.
  - Hecho cuando:
    - `styles.css` referencia los `woff2` de `@fontsource-variable/instrument-sans` 5.3.1 desde el paquete, sin copiarlos a `web/src/assets/fonts/`;
    - la OFL 1.1 está en `OFL-InstrumentSans.txt`;
    - el README anota el paquete, la versión y el peso medido;
    - Instrument Sans solo se aplica en `.auth-layout`;
    - no hay ninguna petición a Google Fonts ni a una CDN;
    - el panel está animado con `@keyframes` (turno de quien habla y barras, con las clases de la sala de voz y del chat reales) y la animación se anula con movimiento reducido;
    - dos columnas desde unos 880 px y una sola por debajo, sin panel;
    - campos de 48 px con foco visible (el `:focus-visible` de la app);
    - colores solo con tokens y el pie en `--dim`;
    - centrado con `margin-block: auto` que no recorta a 900×600.
- [x] **T-51** Páginas de acceso de la app sobre `AuthLayout`.
  - Requisitos: RF-22.
  - Archivos: `web/src/pages/AuthPages.tsx` (`AuthShell`, `:13-24`, se sustituye; login `:34-73`; registro `:75-123`; invitación `:136-169`).
  - Dependencias: T-49, T-50.
  - Hecho cuando:
    - login, registro, invitación y su error usan `AuthLayout` con los titulares de D-29;
    - el login lleva `PasswordInput` y «Entrando…» mientras envía;
    - el registro conserva `PasswordField`, la repetición y la validación del sprint 007;
    - no aparecen «¿La olvidaste?», «Privacidad» ni «Términos».
- [x] **T-52** Pruebas del rediseño.
  - Requisitos: RF-22, RNF-12.
  - Archivos:
    - nuevos: `web/src/components/AuthLayout.test.tsx`, `web/src/components/PasswordInput.test.tsx`, `web/e2e/acceso.spec.ts`;
    - existentes: `web/src/pages/AuthPages.test.tsx`, `web/e2e/sesion.spec.ts` (`:65`, `:71`, `:83`, titular; `:75`, `:91`, `exact: true`).
  - Dependencias: T-51.
  - Hecho cuando:
    - Vitest cubre los CA de RF-22;
    - `acceso.spec.ts` hace las capturas a 360×740, 900×600 y 1280×800 y prueba el movimiento reducido (RNF-12);
    - comprueba que Instrument Sans carga del mismo origen sin peticiones a terceros (RNF-11);
    - `npm run build`, `npm run lint`, `npm test` y la e2e completa están en verde.
- [x] **T-53** Revisión del supervisor del incremento R. Resultado: APROBADO; observaciones en las notas del incremento R, al principio de este archivo.
  - Requisitos: RF-22, RNF-11, RNF-12.
  - Archivos: ninguno (revisión). Se le pasan el diseño de referencia y las capturas.
  - Dependencias: T-49 a T-52.
  - Hecho cuando: hay informe `APROBADO` o `CAMBIOS REQUERIDOS`.

## 1. Keycloak local, realm y tema

- [ ] **T-05** Imagen de Keycloak, base de datos y compose local definitivos.
  - Requisitos: RF-02, RNF-08.
  - Archivos: `infra/keycloak.Dockerfile` (tres etapas, digests), `infra/keycloak.Dockerfile.dockerignore`, `infra/keycloak/init-db.sh`, `infra/docker-compose.yml` (`keycloak-db-init`, `keycloak`, variables de la API y del gateway), `infra/.env.example`.
  - Dependencias: T-04.
  - Hecho cuando: se cumplen los CA de RF-02 en local, incluido `keycloak-db-init` dos veces sin tocar `somoscotorra`; la configuración no tiene secretos literales.
- [ ] **T-06** Realm `cotorra`.
  - Requisitos: RF-03, RF-05.
  - Archivos: `infra/keycloak/realm-cotorra.json`.
  - Dependencias: T-05.
  - Hecho cuando: se cumplen los CA de RF-03: registro con nombre visible y repetición, sin «He olvidado mi contraseña», bloqueo tras 5 fallos, sin contraseña directa en `cotorra-api`, cuenta de servicio con los permisos mínimos, sin listeners de eventos y consola de cuenta inaccesible.
- [ ] **T-07** Rutas `/idp` y límite `idp-login` en el gateway.
  - Requisitos: RF-02, RNF-02, RNF-04.
  - Archivos: `api/src/SomosCotorra.Gateway/appsettings.json`, `api/src/SomosCotorra.Gateway/Program.cs` y sus opciones; `api/tests/SomosCotorra.Gateway.Tests/RoutingTests.cs`, `RateLimitingTests.cs`.
  - Dependencias: T-05.
  - Hecho cuando: el realm y los recursos se reenvían; `/idp/admin/*` y `/idp/realms/master/*` dan 404; el 21.º POST a `login-actions` en 60 s da 429; hay pruebas de las seis categorías; `dotnet test api/tests/SomosCotorra.Gateway.Tests/SomosCotorra.Gateway.Tests.csproj` en verde.
- [ ] **T-08** Proxy de `/idp` en Vite.
  - Requisitos: RF-02.
  - Archivos: `web/vite.config.ts`.
  - Dependencias: T-05.
  - Hecho cuando: `npm run dev` sirve las páginas de Keycloak en `http://localhost:5173/idp/...`.
- [ ] **T-09** Tema de Keycloakify.
  - Requisitos: RF-04, RF-22, RNF-09, RNF-11, RNF-12.
  - Archivos: `web/idp-theme/**` (`main.tsx`, `KcPage.tsx`, `Template.tsx` sobre `AuthLayout` con `doUseDefaultCss=false`, `i18n.ts`, `pages/{Login,Register,LoginUpdatePassword,Error,Info}.tsx` y sus pruebas), `web/vite.idp.config.ts`, `web/package.json` (`keycloakify` exacto y `build:idp-theme`), `web/package-lock.json`, `tsconfig`/ESLint, `web/vite.config.ts` (`include` de Vitest).
  - Dependencias: T-04, T-06, T-53.
  - Hecho cuando:
    - se cumplen los CA de RF-04, RF-22 (lado del tema), RNF-09, RNF-11 y RNF-12;
    - «Regístrate» enlaza a `/register` de la app;
    - el login usa `PasswordInput`;
    - las páginas por defecto se ven legibles dentro de `AuthLayout`;
    - no hay copias de `PasswordField.tsx`, `passwordPolicy.ts` ni `AuthLayout.tsx` (una sola definición de `PASSWORD_RULES`);
    - el JAR se genera y Keycloak lo carga sin violaciones de CSP (fuentes y logo incluidos).
- [ ] **T-10** Tabla de vectores de la política.
  - Requisitos: RF-05.
  - Archivos: `web/src/components/passwordPolicy.vectors.json` (nuevo), `web/src/components/passwordPolicy.test.ts`, `api/tests/SomosCotorra.Api.Tests/PasswordPolicyTests.cs`.
  - Dependencias: T-06.
  - Hecho cuando: la tabla incluye todos los casos de RF-05; Vitest e Identity dan el resultado esperado en todos (la comprobación en Keycloak va en T-31).
- [ ] **T-11** CI: job `idp-theme` e imagen de Keycloak.
  - Requisitos: RNF-07, RNF-08.
  - Archivos: `.github/workflows/ci.yml`.
  - Dependencias: T-05, T-09.
  - Hecho cuando: el job nuevo (acciones fijadas por SHA, Temurin 21, Node 22) genera el JAR e `imagenes` construye `infra/keycloak.Dockerfile`; el resto de jobs no cambia.
- [ ] **T-12** Revisión del supervisor del incremento 1.
  - Requisitos: RF-02 a RF-05, RNF-02, RNF-04, RNF-07 a RNF-09.
  - Archivos: ninguno (revisión).
  - Dependencias: T-05 a T-11.
  - Hecho cuando: hay informe `APROBADO` o `CAMBIOS REQUERIDOS`.

## 2. API: modos, OIDC y perfil local

- [ ] **T-13** Modos de autenticación y `GET /api/auth/options`.
  - Requisitos: RF-06.
  - Archivos: `Common/Options.cs` (`AuthOptions.Mode`, `ReauthMinutes`, `OidcOptions`, `IdpAdminOptions`), `Program.cs` (validación condicionada), `Auth/AuthModeFilter.cs` (nuevo), `Auth/AuthEndpoints.cs`, `Account/AccountEndpoints.cs`.
  - Dependencias: T-12.
  - Hecho cuando: la tabla de RF-06 se cumple por modo; un modo desconocido impide arrancar; en `local` no se valida la configuración de OIDC.
- [ ] **T-14** Migración `OidcSessions`.
  - Requisitos: RF-08, RF-12, RF-14, RF-15, RNF-10.
  - Archivos: `Auth/User.cs` (`IdpDisabledAt`, `RefreshToken.IdpSessionId`, `ReauthenticatedAt`), entidad `IdpUserDeletion`, `Data/SomosCotorraDbContext.cs`, `Data/Migrations/*_OidcSessions*.cs` y snapshot (`dotnet tool restore` y `dotnet ef migrations add OidcSessions --project api/src/SomosCotorra.Api`), `Auth/TokenService.cs` (copiar los campos al rotar).
  - Dependencias: T-13.
  - Hecho cuando: la migración solo añade columnas nulables y la tabla `IdpUserDeletions`; la rotación conserva `IdpSessionId` y `ReauthenticatedAt` (prueba).
- [ ] **T-15** Cliente de la Admin API y su doble.
  - Requisitos: RF-10, RF-13, RF-14, RF-15, RF-16, RNF-03.
  - Archivos: `Auth/Idp/IIdpAdminClient.cs`, `Auth/Idp/KeycloakAdminClient.cs` (nuevos), `Program.cs` (registro), `Support/FakeIdpAdmin.cs` (nuevo).
  - Dependencias: T-13.
  - Hecho cuando: el token `client_credentials` se cachea hasta su caducidad, hay tope de tiempo por llamada, los logs solo llevan IDs y el doble registra las llamadas para las pruebas.
- [ ] **T-16** Manejador OIDC y `GET /api/auth/oidc/start`.
  - Requisitos: RF-07, RNF-01, RNF-04, RNF-08.
  - Archivos: `SomosCotorra.Api.csproj` (`Microsoft.AspNetCore.Authentication.OpenIdConnect` alineado con 10.0.16), `Program.cs`, `Auth/Oidc/OidcEndpoints.cs`, `Auth/Oidc/ReturnTo.cs` (nuevos), `Invites/InviteEndpoints.cs` (`PeekAsync`).
  - Dependencias: T-13, T-14.
  - Hecho cuando: se cumplen los CA de RF-07 (S256, sin redirección abierta, invitación sin consumir, `reauth` sin cookie a `/login?error=session`); las cookies de correlación y nonce son `Lax` con `Path=/api/auth/oidc`.
- [ ] **T-17** Callback, sesión propia y alta del perfil local.
  - Requisitos: RF-08, RF-09, RNF-01.
  - Archivos: `Auth/Oidc/OidcCallback.cs`, `Auth/Oidc/LocalProfile.cs` (nuevos), `Auth/AuthEndpoints.cs` (`StartSessionAsync` con `idpSessionId` y `RegistrationLockKey` como `internal`).
  - Dependencias: T-15, T-16.
  - Hecho cuando: se cumplen los CA de RF-08 y RF-09: sesión con `sub` local; rechazo de `iss`, `aud`, nonce o firma inválidos; primer usuario; `invite_required`; concurrencia con una sola invitación y con el mismo `sub`; `account_conflict` sin vincular; `MemberJoined`.
- [ ] **T-18** Cierre de sesión y cierre de todas las sesiones con Keycloak.
  - Requisitos: RF-10.
  - Archivos: `Auth/AuthEndpoints.cs` (`Logout`), `Account/AccountEndpoints.cs` (`LogoutAll`).
  - Dependencias: T-15, T-17.
  - Hecho cuando: se cumplen los CA de RF-10, incluida la Admin API caída (204 y aviso sin correo).
- [ ] **T-19** Soporte de pruebas OIDC y helper de sesión.
  - Requisitos: RNF-07.
  - Archivos: `Support/FakeOidcProvider.cs`, `Support/OidcFlow.cs` (nuevos), `Support/ApiFactory.cs` (`SignInAsync`; `CreateUserAsync` lo usa), `EndpointMapTests.cs`.
  - Dependencias: T-16.
  - Hecho cuando: el flujo completo se ejecuta en una prueba sin Keycloak; la suite existente sigue en verde con `CreateUserAsync` sin pasar por `/api/auth/login`; `EndpointMapTests` incluye `/api/auth/options`, `/api/auth/oidc/start` y `/api/auth/oidc/callback`.
- [ ] **T-20** Pruebas de modos, OIDC y cierre de sesión.
  - Requisitos: RF-06 a RF-10, RNF-01, RNF-03, RNF-04.
  - Archivos: `OidcTests.cs`, `AuthModeTests.cs` (nuevos).
  - Dependencias: T-17 a T-19.
  - Hecho cuando: cubren las seis categorías y los CA citados, incluidos los logs sin correo, código ni id_token (`CaptureLoggerProvider`) y la política `auth` en `start`; `dotnet test` en verde.
- [ ] **T-21** Revisión del supervisor del incremento 2.
  - Requisitos: RF-06 a RF-10, RNF-01, RNF-03, RNF-04, RNF-07.
  - Archivos: ninguno (revisión).
  - Dependencias: T-13 a T-20.
  - Hecho cuando: hay informe del supervisor.

## 3. API: cuenta y reconciliación

- [ ] **T-22** Claim `rat` y reautenticación reciente.
  - Requisitos: RF-12.
  - Archivos: `Auth/TokenService.cs` (`CreateAccessToken` con `reauthenticatedAt`; `RotateAsync` lo devuelve), `Auth/AuthEndpoints.cs` (`Refresh`), `Auth/RecentAuth.cs` (nuevo), `Common/ApiResults.cs` (`Forbidden` con extensiones), `Auth/Oidc/OidcCallback.cs` (`reauth`).
  - Dependencias: T-21.
  - Hecho cuando: se cumplen los CA de RF-12 (403 con `reauth: true`, nunca 401; `auth_time` anterior no marca nada).
- [ ] **T-23** Cambio de contraseña con `UPDATE_PASSWORD`.
  - Requisitos: RF-11.
  - Archivos: `Auth/Oidc/OidcCallback.cs`.
  - Dependencias: T-22.
  - Hecho cuando: se cumplen los CA de RF-11: dos sesiones, la otra cae; `cancelled` no revoca nada; un `sub` ajeno no cambia nada.
- [ ] **T-24** Cambio de correo en modo `oidc`.
  - Requisitos: RF-13, RNF-03.
  - Archivos: `Account/AccountEndpoints.cs` (`ChangeEmail`).
  - Dependencias: T-22.
  - Hecho cuando: se cumplen los CA de RF-13; en `local` y `dual` las pruebas existentes de `AccountTests` siguen en verde.
- [ ] **T-25** Borrado de cuenta con baja en Keycloak y outbox.
  - Requisitos: RF-14.
  - Archivos: `Account/AccountEndpoints.cs` (`DeleteAccount`), `Auth/Idp/IdpDeletionService.cs` (nuevo), `Program.cs` (servicio en segundo plano).
  - Dependencias: T-22.
  - Hecho cuando: se cumplen los CA de RF-14 (vínculo borrado, outbox, Admin API caída y recuperación, Owner sin encolar y nuevo registro con `Guid` nuevo); la anonimización existente no cambia.
- [ ] **T-26** Reconciliación con Keycloak.
  - Requisitos: RF-15.
  - Archivos: `Auth/Idp/IdpReconciliationService.cs` (nuevo), `Auth/SessionValidator.cs`, `Auth/TokenService.cs` (`IdpDisabledAt`), `Program.cs`.
  - Dependencias: T-21.
  - Hecho cuando: se cumplen los CA de RF-15, incluida la salvaguarda (listado vacío o con el 50 % ausente: nadie pierde la sesión) y `DeleteOrphans=false`.
- [ ] **T-27** Pruebas de cuenta y reconciliación.
  - Requisitos: RF-11 a RF-15, RNF-03.
  - Archivos: `OidcAccountTests.cs`, `IdpReconciliationTests.cs` (nuevos).
  - Dependencias: T-23 a T-26.
  - Hecho cuando: cubren las seis categorías (`Support/FixedTime.cs` para los plazos) y los logs sin correo; `dotnet test` en verde.
- [ ] **T-28** Revisión del supervisor del incremento 3.
  - Requisitos: RF-11 a RF-15.
  - Archivos: ninguno (revisión).
  - Dependencias: T-22 a T-27.
  - Hecho cuando: hay informe del supervisor.

## 4. Migración de cuentas

- [ ] **T-29** Análisis del hash de Identity v3.
  - Requisitos: RF-16.
  - Archivos: `Auth/Idp/IdentityV3Hash.cs`, `api/tests/SomosCotorra.Api.Tests/IdentityV3HashTests.cs` (nuevos).
  - Dependencias: T-28. Si la PdC falló en P4, la alternativa elegida por el usuario en T-04.
  - Hecho cuando: hay pruebas de SHA-512 (con `PasswordHasher<User>`), SHA-256, v2, base64 inválido, hash truncado y sal vacía, y la conversión a `secretData` y `credentialData` coincide con lo que aceptó Keycloak en la PdC.
- [ ] **T-30** Subcomando `idp-migrate`.
  - Requisitos: RF-16, RF-20, RNF-03, RNF-10.
  - Archivos: `Auth/Idp/IdpMigrationCommand.cs` (nuevo), `Program.cs` (despacho antes de `WebApplication.CreateBuilder`, `Program.cs:27`).
  - Dependencias: T-15, T-29.
  - Hecho cuando: funcionan `--dry-run`, `--sync` (rechazado en `oidc`), `--verify`, `--registration on|off` y `--report-local-gaps`; la salida solo tiene IDs y totales; el código de salida es distinto de 0 ante fallos o huecos; no se migran los usuarios borrados.
- [ ] **T-31** Pruebas contra un Keycloak real.
  - Requisitos: RF-05, RF-16, RNF-07.
  - Archivos: `api/tests/SomosCotorra.Api.Tests/KeycloakRealTests.cs` (nuevo; patrón de `LiveKitRealTests.cs`), realm de prueba en los recursos de las pruebas.
  - Dependencias: T-30.
  - Hecho cuando: se cumplen los CA de RF-16 (login con los hashes importados SHA-512 y SHA-256, rechazo con otra contraseña, segunda ejecución sin cambios y `--verify` sin huecos) y los vectores de RF-05 dan el mismo resultado en Keycloak; la contraseña directa solo está habilitada en el realm de prueba.
- [ ] **T-32** Revisión del supervisor del incremento 4.
  - Requisitos: RF-05, RF-16.
  - Archivos: ninguno (revisión).
  - Dependencias: T-29 a T-31.
  - Hecho cuando: hay informe del supervisor.

## 5. Web y e2e

- [ ] **T-33** Modo en la web y páginas de entrada, registro e invitación.
  - Requisitos: RF-17.
  - Archivos: `src/api/client.ts` (`authApi.options`), `src/auth/AuthContext.tsx` (`mode`), `src/auth/oidc.ts` (nuevo), `src/pages/AuthPages.tsx` (rama `oidc` sobre `AuthLayout`; `invite_required` enlaza a `/register`).
  - Dependencias: T-21, T-53.
  - Hecho cuando: se cumplen los CA de RF-17; en `local` las pruebas existentes de `AuthPages.test.tsx` pasan sin cambios.
- [ ] **T-34** Configuración de usuario en modo `oidc`.
  - Requisitos: RF-18.
  - Archivos: `src/account/AccountSection.tsx`, `src/account/DangerZoneSection.tsx`, `src/account/ReauthGate.tsx` (nuevo), `src/api/session.ts` (helper de `rat` junto a `tokenExpiry`), `src/api/client.ts` (`accountApi`).
  - Dependencias: T-28, T-33.
  - Hecho cuando: se cumplen los CA de RF-18 (sin `rat`, «Confirmar identidad» y sin envío; un 403 con `reauth` no cierra la sesión; `?password=` se anuncia y se limpia; ningún dato personal guardado en el navegador).
- [ ] **T-35** Pruebas de Vitest de la web en modo `oidc`.
  - Requisitos: RF-17, RF-18.
  - Archivos: `src/pages/AuthPages.test.tsx`, `src/auth/oidc.test.ts`, `src/account/ReauthGate.test.tsx` (nuevos o ampliados), `src/pages/UserSettingsPage.test.tsx`.
  - Dependencias: T-33, T-34.
  - Hecho cuando: cubren los dos modos, incluido que `/login` en `oidc` muestra «Entrar» y no navega sola (decisión 10 del usuario); `npm run build`, `npm run lint` y `npm test` están en verde.
- [ ] **T-36** Helpers de e2e con el tema real.
  - Requisitos: RNF-07.
  - Archivos: `e2e/support.ts` (`registrarConKeycloak`, `entrarConKeycloak`), `e2e/global-setup.ts`.
  - Dependencias: T-09, T-33.
  - Hecho cuando: el usuario base y los usuarios de cada prueba se crean a través del tema en modo `oidc` y las e2e que no tocan la autenticación pasan sin cambios.
- [ ] **T-37** e2e de sesión, perfil y Keycloak.
  - Requisitos: RF-08 a RF-14, RF-17, RF-18, RNF-06.
  - Archivos: `e2e/sesion.spec.ts`, `e2e/perfil.spec.ts`, `e2e/keycloak.spec.ts` (nuevo), `README.md` (cómo ejecutar las e2e con `AUTH_MODE=oidc`).
  - Dependencias: T-36, T-34.
  - Hecho cuando: cubren registro con invitación, `invite_required`, el indicador del tema, cambio de contraseña y entrada con la nueva, reautenticación para el correo y el borrado, y cierre de sesión que pide de nuevo la contraseña; `npm run test:e2e` en verde con el stack en `oidc`.
- [ ] **T-38** Revisión del supervisor del incremento 5.
  - Requisitos: RF-17, RF-18, RNF-07.
  - Archivos: ninguno (revisión).
  - Dependencias: T-33 a T-37.
  - Hecho cuando: hay informe del supervisor.

## 6. Producción y documentación

- [ ] **T-39** Compose de producción y variables.
  - Requisitos: RF-02, RNF-05.
  - Archivos: `infra/docker-compose.prod.yml` (`keycloak-db-init`; `keycloak` con `mem_limit`, heap, `x-logging`, healthcheck, `127.0.0.1:8090` y `KC_PROXY_TRUSTED_ADDRESSES`; variables de la API y del gateway), `infra/env.prod.example`.
  - Dependencias: T-38.
  - Hecho cuando: `docker compose -f infra/docker-compose.prod.yml config` es válido sin secretos literales y la subred e IP fijas no cambian.
- [ ] **T-40** Caddy: `/idp`, bloqueos y CSP separada.
  - Requisitos: RF-02, RNF-02.
  - Archivos: `infra/Caddyfile`.
  - Dependencias: T-39.
  - Hecho cuando: se cumplen los CA de RNF-02 (una sola CSP en `/idp`; la de la app sin cambios fuera; admin, master y la consola de cuenta inaccesibles) comprobados con la imagen de Caddy y la PdC P3; `/idp` va antes de la SPA.
- [ ] **T-41** Copias y restauración con la base de Keycloak.
  - Requisitos: RF-19.
  - Archivos: `infra/backup.sh`, `infra/restore.sh`, `infra/backup-common.sh` (si procede).
  - Dependencias: T-39.
  - Hecho cuando: se cumplen los CA de RF-19 (dos volcados válidos, restauración con Keycloak parado durante el intercambio, compatibilidad con copias antiguas); `infra/deploy.sh` no cambia.
- [ ] **T-42** Guía de producción.
  - Requisitos: RF-20, RNF-02, RNF-05.
  - Archivos: `infra/PRODUCCION.md` (secciones «Keycloak» y «Transición a Keycloak y vuelta atrás»; actualizar «Copias de seguridad y restauración» y «Content-Security-Policy y Permissions-Policy»).
  - Dependencias: T-30, T-39 a T-41.
  - Hecho cuando: la guía cubre los pasos de RF-20, la administración por túnel SSH, el consumo medido, la alternativa con subdominio y el primer despliegue (incluido el caso de que la construcción no quepa en `--wait-timeout 600`); no tiene secretos ni datos reales.
- [ ] **T-43** Ensayo de transición y reversión en local.
  - Requisitos: RF-20, RNF-05, RNF-06, RNF-10.
  - Archivos: ninguno (ensayo); el resultado se anota en este `tasks.md`.
  - Dependencias: T-37, T-42.
  - Hecho cuando:
    - con usuarios ficticios sembrados en modo `local`, todos entran tras el corte con su contraseña anterior;
    - una sesión previa sigue viva;
    - el portable del escritorio entra sin salir de su ventana (sin inyectar teclas ni abrir el navegador del usuario);
    - la reversión a `local` funciona sin restaurar copias;
    - Keycloak queda por debajo de 1 GB.
- [ ] **T-44** Documentación general.
  - Requisitos: RNF-07, RNF-08.
  - Archivos: `README.md` (modos, flujo, endpoints, `rat`), `AGENTS.md` (línea de estado, comandos del tema, Java y Maven), `plan-arquitectura-y-fases.md` (línea 37 y sprint), `desktop/README.md` (inicio de sesión en `/idp` dentro de la ventana).
  - Dependencias: T-42.
  - Hecho cuando: los textos coinciden con la implementación y no contienen credenciales ni datos reales.
- [ ] **T-45** Verificación global y revisión final del supervisor.
  - Requisitos: todos los de los incrementos 1 a 6.
  - Archivos: ninguno. Propuesta de mensajes de commit en Conventional Commits, sin atribución a IA.
  - Dependencias: T-43, T-44.
  - Hecho cuando: pasan `dotnet build` y `dotnet test api/SomosCotorra.slnx`, `npm run build`, `npm run lint`, `npm test`, `npm run build:idp-theme`, `npm run test:e2e` (en `oidc`), `docker build -f infra/keycloak.Dockerfile .` y `node .githooks/scan-leaks.mjs --all`; hay informe del supervisor. Dos rechazos seguidos implican consultar al usuario. El corte en producción lo hace el usuario con la guía.

## 7. Retirada del modo local (condicionada)

- [ ] **T-46** Aprobación del usuario para retirar el modo local.
  - Requisitos: RF-21, D-14.
  - Archivos: este `tasks.md` (anotar la fecha y la aprobación).
  - Dependencias: T-45, el corte en producción hecho y pasada la ventana de reversión.
  - Hecho cuando: el usuario lo aprueba expresamente.
- [ ] **T-47** Retirada del modo local.
  - Requisitos: RF-21.
  - Archivos: migración que pone `PasswordHash` a nulo; `Auth/AuthEndpoints.cs`, `Account/AccountEndpoints.cs`, `Account/CurrentPassword.cs`, `Auth/AuthModeFilter.cs`, `Common/Options.cs`, `Auth/Idp/IdpMigrationCommand.cs`, las ramas `local` de `web/`, las pruebas asociadas y la documentación.
  - Dependencias: T-46.
  - Hecho cuando: se cumplen los CA de RF-21 y todas las suites están en verde.
- [ ] **T-48** Revisión del supervisor del incremento 7.
  - Requisitos: RF-21.
  - Archivos: ninguno (revisión).
  - Dependencias: T-47.
  - Hecho cuando: hay informe del supervisor.

## Trazabilidad requisito a tareas

| Requisito | Tareas |
|---|---|
| RF-01 Prueba de concepto y puerta | T-01, T-02, T-03, T-04 |
| RF-02 Keycloak en la infraestructura | T-01, T-05, T-07, T-08, T-39, T-40 |
| RF-03 Realm `cotorra` | T-06 |
| RF-04 Tema de Keycloakify | T-09, T-53 |
| RF-05 Política coherente | T-03, T-06, T-10, T-31 |
| RF-06 Modos de autenticación | T-13, T-20 |
| RF-07 Inicio del flujo OIDC | T-16, T-20 |
| RF-08 Callback y sesión propia | T-14, T-17, T-20, T-37 |
| RF-09 Alta del perfil e invitaciones | T-17, T-20, T-37 |
| RF-10 Cierre de sesión | T-15, T-18, T-20, T-37 |
| RF-11 Cambio de contraseña | T-23, T-27, T-37 |
| RF-12 Reautenticación reciente | T-14, T-22, T-27, T-37 |
| RF-13 Cambio de correo | T-15, T-24, T-27, T-37 |
| RF-14 Borrado con baja en Keycloak | T-14, T-15, T-25, T-27, T-37 |
| RF-15 Reconciliación | T-14, T-15, T-26, T-27 |
| RF-16 Migración de cuentas | T-15, T-29, T-30, T-31 |
| RF-17 Web: entrada, registro e invitación | T-33, T-35, T-37 |
| RF-18 Web: configuración de usuario | T-34, T-35, T-37 |
| RF-19 Copias y restauración | T-41 |
| RF-20 Transición y reversión | T-30, T-42, T-43 |
| RF-21 Retirada del modo local | T-46, T-47, T-48 |
| RF-22 Rediseño de las pantallas de acceso | T-49, T-50, T-51, T-52, T-53, T-09, T-33 |
| RNF-01 Seguridad del flujo OIDC | T-16, T-17, T-20 |
| RNF-02 Aislamiento y CSP de `/idp` | T-02, T-07, T-40, T-42 |
| RNF-03 Privacidad y logs | T-03, T-15, T-20, T-24, T-27, T-30 |
| RNF-04 Límites y fuerza bruta | T-06, T-07, T-16, T-20 |
| RNF-05 Recursos y arranque | T-01, T-39, T-42, T-43 |
| RNF-06 Compatibilidad con clientes | T-02, T-37, T-43 |
| RNF-07 Pruebas y CI | T-11, T-19, T-20, T-31, T-36, T-44 |
| RNF-08 Dependencias y versiones | T-04, T-05, T-09, T-11, T-16, T-44 |
| RNF-09 Accesibilidad del tema | T-09 |
| RNF-10 Reversibilidad | T-14, T-30, T-43 |
| RNF-11 Rediseño compatible con la CSP | T-49, T-50, T-09, T-40 |
| RNF-12 Tamaños, movimiento y accesibilidad del rediseño | T-49, T-50, T-52, T-09 |
