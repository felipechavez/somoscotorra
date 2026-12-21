# Integración de Keycloak: tareas

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [plan.md](plan.md)

Estado: los incrementos R, 0, 1, 2, 3, 4, 5, 5B y 6 están hechos y revisados (T-12, T-21, T-28, T-32, T-38 y T-70 aprobadas). La revisión final T-45 dio `CAMBIOS REQUERIDOS` solo por una consulta SQL errónea en `infra/PRODUCCION.md` (tabla `"Users"` en lugar de `"AspNetUsers"`), ya corregida junto con cuatro notas menores de la guía; el resto quedó aprobado. Queda sin implementar el incremento 7 (retirada del modo local, condicionada). **El corte a Keycloak se hizo en producción el 21-12-2026: producción está en modo `oidc`** (detalle en «Corte en producción», justo debajo).

**Antes del corte (todo hecho):**
- ~~T-11~~ hecha: la CI de `main` salió en verde (confirmado por el usuario el 21-12-2026).
- ~~T-55~~ hecha el 21-12-2026: **pasa** (las passkeys en el escritorio quedan sin probar, lo que no bloquea el corte). Detalle en T-55.
- Comprobaciones en el VPS, hechas el 21-12-2026 al activar el perfil `idp` (paso 2 de la transición, todavía en `local`): NTP sincronizado (`timedatectl`); construcción de la imagen de Keycloak en el VPS y `keycloak` sano; TLS real con el dominio de producción (el `issuer` del realm responde por HTTPS con el dominio público); `/idp/admin/` y `/idp/realms/master` dan 404 desde fuera y Keycloak solo escucha en `127.0.0.1:8090`; túnel SSH y consola funcionando, con el ajuste del realm `master`, un administrador propio con MFA y el administrador temporal borrado. Sin anotar: el tiempo y la memoria de la construcción en frío.
- ~~Decisión abierta~~ resuelta por la **decisión 21** (no volver atrás y añadir una herramienta): en una reversión, las cuentas creadas o con la contraseña cambiada en Keycloak después del corte (que lista `idp-migrate --report-local-gaps --since <hora tras --sync>`) recuperan el acceso en `local` con `idp-admin local-password-reset <id>` (T-72, hecha).

**Corte en producción (21-12-2026, horas en UTC; lo hizo el usuario siguiendo `infra/PRODUCCION.md`, «Transición a Keycloak y vuelta atrás»):**
- Paso 2 (activar Keycloak, aún en `local`): perfil `idp` con los cuatro secretos nuevos en `infra/.env`; Keycloak sano y comprobaciones de la sección «Keycloak» correctas (ver la viñeta de las comprobaciones en el VPS).
- Antes de empezar: reinicio del VPS (pendiente del sistema) con todos los servicios sanos; copia `20261221T041824Z` (04:18), también copiada fuera del VPS; NTP sincronizado.
- Paso 3 (`dual`): `idp-migrate --dry-run` con 8 usuarios activos, 8 por crear, 0 conflictos y 0 que requieren alternativa (salida 0); `idp-migrate`: 8 creados, 0 fallos (salida 0); `--verify`: 0 huecos (salida 0). El usuario entró por `/api/auth/oidc/start` con su contraseña de siempre y dio de alta la app de autenticación; `--verify` pasó a «con segundo factor: 1; sin segundo factor: 7», lo que confirma que `--sync` (ejecutado antes) no borra el segundo factor.
- Paso 4 (corte): copia previa al corte `20261221T042434Z` (04:24); `idp-migrate --sync`: 8 ya vinculados y 8 sincronizados, 0 fallos (salida 0); **hora tras `--sync`: `2026-12-21T04:24:51Z`** (la que pide una reversión); `--verify`: 0 huecos (salida 0); `AUTH_MODE=oidc`; `idp-admin revoke-all-sessions --yes`: 8 usuarios con el sello rotado y 888 refresh revocados (salida 0); API reiniciada y sana; `/api/auth/options` devuelve `{"mode":"oidc"}`; refresh activos tras el reinicio: 0.
- Comprobación final del usuario: entrada por la web y por la **app de escritorio portable instalada** (la de producción, no la compilación de depuración de T-55), con Keycloak dentro de la ventana: correcta.
- Pendiente: `idp-migrate --verify` con 0 huecos antes de `2026-12-22T04:24Z` (24 h; con `Oidc__DeleteOrphans=true` la reconciliación borra de Keycloak a quien quede sin vínculo); vigilancia de logs del paso 5; ventana de reversión a `local` hasta el 28-12-2026 (paso 6 de la guía, con `local-password-reset` para las cuentas cambiadas tras el `--sync`); después, el incremento 7 (T-46: aprobación del usuario para retirar el modo local).

**Prueba de concepto:** `poc.md` está escrito y lo ha revisado el `supervisor`. Sus hallazgos ya están en el plan (RF-03, RF-04, RF-05, RF-07, RF-16, RNF-03, T-05, T-06, T-09, T-16, T-39 y las decisiones abiertas A-01 a A-07 de [intent.md](intent.md)).
- Verificado: P4, la importación de los hashes de Identity v3.
- Sin verificar:
  - el escritorio (P8);
  - Caddy (CSP y bloqueos de `/idp` con la imagen de producción);
  - el proxy de Vite persistido;
  - el tema con el indicador de fortaleza.
- **MFA dentro del alcance** (decisiones 11 y 12 del usuario): TOTP, códigos de recuperación y passkeys como segundo factor. Las tareas nuevas son T-54 a T-63, numeradas al final para no renumerar el resto. El soporte en Keycloak 26.8.2 está sin verificar (T-54), igual que las passkeys en el escritorio (T-55, prueba manual del usuario).
- **Decisiones del usuario 13 a 16 (cierran A-08 a A-11):**
  - MFA obligatoria para todos;
  - cierre de todas las sesiones en el corte (tarea T-64);
  - transición corta;
  - passkeys como segundo factor ahora y el inicio solo con passkey más adelante.
  
  Duraciones de D-14 (confirmadas por la decisión 18): fase `dual` de 24 h como máximo y ventana de reversión de 7 días.
- **Decisión 17 del usuario («si»):**
  - D-01 (`/idp`) confirmada;
  - la puerta T-04 queda aprobada con la condición de que T-54 salga bien;
  - la prueba del escritorio (P8 y T-55) se hace antes de producción;
  - se empieza por T-54 y sigue el incremento 1.
- **Decisión 18 del usuario («sí a todo, hice los commits»):**
  - registro cerrado (cierra A-01 y A-04): incremento 5B (T-65 a T-70), con P-01 a P-05 cerradas por la **decisión 19** («si a todo»): alternativa A, `login_hint`, la invitación se gasta al crear la cuenta, se retira `idp-migrate --registration` y la prueba del escritorio se hace con `npm run dev` en `desktop/` contra el stack local;
  - D-14 confirmada: `dual` de 24 h como máximo y reversión en 7 días;
  - consola de Keycloak solo por túnel SSH;
  - prueba del escritorio a mano antes del corte (cierra A-07; pasos en T-71, resultado en T-55).
- **T-04 hecha:** la prueba de concepto se hizo y su puerta se aprobó (decisión 17, con la condición de T-54, que salió bien). El incremento 0 (prueba de concepto) es una puerta: no se empieza el incremento 1 sin el visto bueno del usuario. El incremento R (rediseño del acceso, T-49 a T-53, numeradas al final para no renumerar) no depende de la puerta y debe estar hecho antes del incremento 1.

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

- [x] **T-01** Entorno local de Keycloak para la PdC.
  - Requisitos: RF-01 (P1, P10, P11), RF-02.
  - Archivos: `infra/keycloak.Dockerfile` y su `.dockerignore`, `infra/keycloak/init-db.sh`, `infra/keycloak/realm-cotorra.json` (borrador), `infra/docker-compose.yml`, `infra/.env.example`; esqueleto mínimo de `web/idp-theme/`, con su `vite.config.ts` propio (`web/idp-theme/vite.config.ts`; Keycloakify 11 no admite `web/vite.idp.config.ts`).
  - Dependencias: ninguna. Java y Maven no están instalados: el JAR se construye en Docker, o se instalan con aprobación del usuario.
  - Hecho cuando: `keycloak` arranca sano detrás de Vite y del gateway en `http://localhost:5173/idp`, carga el JAR del tema y se miden la RAM y el tiempo de arranque.
- [x] **T-02** Flujos OIDC con una app mínima desechable, fuera del repositorio (directorio temporal).
  - Requisitos: RF-01 (P2, P3, P6, P7, P8, P11).
  - Archivos: ninguno del repositorio.
  - Dependencias: T-01.
  - Hecho cuando: hay evidencias del `iss` público con canal trasero interno, la CSP mínima del tema, `displayName` en el registro y en el id_token, `prompt=create`, `kc_action=UPDATE_PASSWORD` con `kc_action_status`, `max_age=0` con `auth_time`, las cookies `Lax`/`Strict` en la cadena de redirecciones y el escritorio portable dentro de su ventana (sin inyectar teclas ni abrir el navegador del usuario).
- [x] **T-03** Importación de hashes, política y Admin API con scripts desechables fuera del repositorio.
  - Requisitos: RF-01 (P4, P5, P9, P12), RF-05.
  - Archivos: ninguno del repositorio.
  - Dependencias: T-01.
  - Hecho cuando:
    - hay evidencia de login con hashes de `PasswordHasher<User>` (SHA-512) y SHA-256 importados (y rechazo con otra contraseña);
    - `regexPattern` coincide con la tabla de vectores y su mensaje se puede personalizar;
    - funcionan las operaciones de la Admin API (crear con credencial, correo, sesión por `sid`, cierre de todas y borrado);
    - los logs no tienen correos.
- [x] **T-04** Informe `poc.md`, revisión del `supervisor` y puerta de decisión del usuario.
  - Requisitos: RF-01.
  - Archivos: `.claude/plans/008-integracion-keycloak/poc.md` (nuevo).
  - Dependencias: T-01 a T-03 y T-54 (ampliación por MFA). No depende de T-55.
  - Hecho cuando:
    - `poc.md` responde a P1-P12 con versiones exactas y evidencias, sin secretos;
    - el `supervisor` lo revisa;
    - el usuario da el visto bueno y, si P4 falla, elige la alternativa (a) o (b) de D-13;
    - las versiones de Keycloak y Keycloakify quedan fijadas.

- [x] **T-54** Ampliación de la PdC por MFA.
  - Requisitos: RF-01 (P13-P16), RF-23, RF-24, RF-25, RNF-02.
  - Archivos: `.claude/plans/008-integracion-keycloak/poc.md` (sección nueva). Los scripts son desechables y quedan fuera del repositorio.
  - Dependencias: T-01. Necesita descargar la imagen fijada de Keycloak (no está en el equipo).
  - Hecho cuando: `poc.md` responde a P13-P16 con evidencias:
    - soporte completo (no en vista previa) en 26.8.2 de TOTP, los códigos de recuperación y WebAuthn como segundo factor, y sus `.ftl`;
    - `acr` de nivel 2 en el id_token, también tras `max_age=0`;
    - el QR con `img-src 'self' data:`;
    - una passkey en Chromium con el autenticador virtual y RP ID `localhost`.
    Lo que falle se consulta al usuario sin bloquear TOTP.
- [x] **T-55** Prueba manual de passkeys en la app de escritorio (la hace el usuario).
  - Requisitos: RF-01 (P17), RF-28.
  - Archivos: este `tasks.md` (anotar el resultado).
  - Dependencias: T-56 y T-57 (realm y tema con WebAuthn en local) y T-71 (pasos). Los agentes no interactúan con el equipo del usuario ni con Windows Hello. La hace el usuario antes del corte (decisión 18), con la opción de P-05.
  - Hecho cuando: el resultado (pasa, falla o parcial) queda anotado con las versiones de Windows y de WebView2, junto con si una passkey creada en el navegador sirve en el escritorio. Es puerta **solo** de las passkeys en el escritorio y no bloquea T-04, TOTP ni los incrementos.
  - **Resultado (21-12-2026, prueba del usuario): pasa; parcial solo en passkeys (sin probar).**
    - Cómo: `npm run dev` en `desktop/` (compilación de depuración, no el portable; opción de P-05) contra el stack local en `oidc` con `WEBAUTHN_RP_ID=localhost`.
    - Pasos 1 a 3 y 6 de T-71 (RF-30): pasan, todo **dentro de la ventana**, sin abrir el navegador del sistema ni ventanas nuevas: cuenta nueva con invitación desde el formulario de registro; alta obligatoria de la app de autenticación (QR) y códigos de recuperación; vuelta a la app con la sesión abierta; cierre de sesión y entrada con «Entrar», contraseña y código de 6 dígitos; cambio de contraseña con confirmación de identidad («Contraseña cambiada. Se han cerrado tus otras sesiones.») y entrada con la contraseña nueva.
    - Paso 4: en Seguridad, el botón «Añadir passkey» no aparece y se ve el aviso «Las passkeys todavía no se pueden añadir desde la app de escritorio: hazlo desde el navegador». Paso 5 no probado: sigue **sin verificar** si una passkey creada en el navegador sirve en el escritorio. Las passkeys en el escritorio siguen ocultas, sin cambios.
    - Equipo: Windows 11 Pro 26H2 (compilación 26300.10251); WebView2 Runtime 159.0.4402.72.
    - Incidencia de la prueba: la portable instalada estaba abierta y `npm run dev` le cedió el control (una sola instancia), así que el registro iba a producción (en `local`), que rechazó las invitaciones locales con «El registro está cerrado». Cerrándola (también desde la bandeja), la ventana de desarrollo funcionó. El README ya pide cerrarla antes.
    - Hallazgos menores, fuera del corte (pendientes para un trabajo aparte): en la página de códigos de recuperación del tema, «Descargar» no descarga nada en la ventana de escritorio, y el usuario decidió quitar «Descargar» e «Imprimir» y dejar solo «Copiar»; en el formulario de registro, la etiqueta «Código de invitación (opcional)» confunde con el registro cerrado. Ambos resueltos en la rama de supresión de ruido: solo «Copiar», y la etiqueta es «Código de invitación» con una ayuda que explica la excepción de la primera cuenta.
    - Consecuencia: la puerta del escritorio para el corte queda superada.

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

- [x] **T-05** Imagen de Keycloak, base de datos y compose local definitivos.
  - Requisitos: RF-02, RNF-03, RNF-08.
  - Archivos: `infra/keycloak.Dockerfile` (tres etapas, digests), `infra/keycloak.Dockerfile.dockerignore`, `infra/keycloak/init-db.sh`, `infra/docker-compose.yml` (`keycloak-db-init` y `keycloak` fuera del perfil `idp` de la PdC, `KC_LOG_LEVEL`, variables de la API y del gateway), `infra/.env.example`.
  - Dependencias: T-04.
  - Hecho cuando:
    - se cumplen los CA de RF-02 en local, incluido `keycloak-db-init` dos veces sin tocar `somoscotorra`;
    - la configuración no tiene secretos literales;
    - `keycloak` tiene `KC_LOG_LEVEL=info,org.keycloak.services.resources.admin.UserResource:error,org.keycloak.services.resources.admin.UsersResource:error` (`poc.md`, P12), y crear o fijar por la Admin API una contraseña que incumple la política no deja ningún correo en los logs.
- [x] **T-06** Realm `cotorra`.
  - Requisitos: RF-03, RF-05.
  - Archivos: `infra/keycloak/realm-cotorra.json`.
  - Dependencias: T-05.
  - Hecho cuando:
    - se cumplen los CA de RF-03: registro con nombre visible y repetición, sin «He olvidado mi contraseña», bloqueo tras 5 fallos, sin contraseña directa en `cotorra-api`, cuenta de servicio con los permisos mínimos (más el scope `kc-admin-api`), sin listeners de eventos y consola de cuenta inaccesible (`account` y `account-console` deshabilitados);
    - **solo están habilitadas** `UPDATE_PASSWORD` y las de MFA (`CONFIGURE_TOTP`, `webauthn-register` y `CONFIGURE_RECOVERY_AUTHN_CODES`). Las demás (`webauthn-register-passwordless`, porque el inicio solo con passkey queda para más adelante, `UPDATE_PROFILE`, `UPDATE_EMAIL`, `VERIFY_EMAIL`, `delete_account`, `delete_credential`…) están deshabilitadas, y `?kc_action=` con cualquiera de ellas no abre nada. `UPDATE_PROFILE` permitiría editar el nombre en contra de RF-03, y quitar factores lo hace la API (D-38);
    - la política usa `[\s\S]*` (RF-05);
    - el registro abierto queda como dice la decisión abierta A-01 cuando el usuario la tome; hasta entonces no se abre en producción. **Actualización:** A-01 está cerrada (registro cerrado, decisión 18) y se aplica en T-65.
- [x] **T-07** Rutas `/idp` y límite `idp-login` en el gateway.
  - Requisitos: RF-02, RNF-02, RNF-04.
  - Archivos: `api/src/SomosCotorra.Gateway/appsettings.json`, `api/src/SomosCotorra.Gateway/Program.cs` y sus opciones; `api/tests/SomosCotorra.Gateway.Tests/RoutingTests.cs`, `RateLimitingTests.cs`.
  - Dependencias: T-05.
  - Hecho cuando: el realm y los recursos se reenvían; `/idp/admin/*` y `/idp/realms/master/*` dan 404; el 21.º POST a `login-actions` en 60 s da 429; hay pruebas de las seis categorías; `dotnet test api/tests/SomosCotorra.Gateway.Tests/SomosCotorra.Gateway.Tests.csproj` en verde.
- [x] **T-08** Proxy de `/idp` en Vite.
  - Requisitos: RF-02.
  - Archivos: `web/vite.config.ts`.
  - Dependencias: T-05.
  - Hecho cuando: `npm run dev` sirve las páginas de Keycloak en `http://localhost:5173/idp/...`.
- [x] **T-09** Tema de Keycloakify.
  - Requisitos: RF-04, RF-22, RNF-09, RNF-11, RNF-12.
  - Archivos: `web/idp-theme/src/**` (`main.tsx`, `login/KcPage.tsx`, `login/Template.tsx` sobre `AuthLayout` con `doUseDefaultCss=false`, `login/i18n.ts`, páginas `Login`, `Register`, `LoginUpdatePassword`, `Error` e `Info` y sus pruebas), `web/idp-theme/vite.config.ts` (el de la PdC; no `web/vite.idp.config.ts`), `web/package.json` (`keycloakify` exacto y `build:idp-theme`), `web/package-lock.json`, `tsconfig`/ESLint, `web/vite.config.ts` (`include` de Vitest).
  - Dependencias: T-04, T-06, T-53.
  - Hecho cuando:
    - se cumplen los CA de RF-04, RF-22 (lado del tema), RNF-09, RNF-11 y RNF-12;
    - «Regístrate» enlaza a `/register` de la app;
    - el login usa `PasswordInput`;
    - las páginas por defecto se ven legibles dentro de `AuthLayout`;
    - no hay copias de `PasswordField.tsx`, `passwordPolicy.ts` ni `AuthLayout.tsx` (una sola definición de `PASSWORD_RULES`);
    - el JAR se genera y Keycloak lo carga sin violaciones de CSP (fuentes y logo incluidos);
    - los botones del ojo tienen icono (en la PdC salían vacíos) y ninguna página queda sin estilos;
    - el indicador de fortaleza (barra y lista) funciona **dentro del tema** en `register` y `login-update-password`, demostrado con Vitest y en Keycloak real (en la PdC no se demostró);
    - una prueba comprueba que el mensaje de `regexPattern` de `i18n.ts` es igual a `PASSWORD_POLICY_ERROR` (P5);
    - el mensaje de cuenta bloqueada sigue lo que el usuario decida en A-05 (por defecto se recomienda igualarlo al de credenciales erróneas).
- [x] **T-10** Tabla de vectores de la política.
  - Requisitos: RF-05.
  - Archivos: `web/src/components/passwordPolicy.vectors.json` (nuevo), `web/src/components/passwordPolicy.test.ts`, `api/tests/SomosCotorra.Api.Tests/PasswordPolicyTests.cs`.
  - Dependencias: T-06.
  - Hecho cuando: la tabla incluye todos los casos de RF-05; Vitest e Identity dan el resultado esperado en todos (la comprobación en Keycloak va en T-31).
- [x] **T-56** MFA en el realm.
  - Requisitos: RF-23, RNF-13.
  - Archivos: `infra/keycloak/realm-cotorra.json` (política OTP, política WebAuthn con el RP ID por entorno, códigos de recuperación y flujo del navegador con niveles de autenticación), `infra/docker-compose.yml` y `infra/.env.example` (RP ID).
  - Dependencias: T-06, T-54.
  - Hecho cuando: se cumplen los CA de RF-23 en local (segundo factor `REQUIRED` para todos y alta obligatoria de TOTP en la primera entrada, códigos de un solo uso, elección entre passkey y TOTP, fallos del segundo factor contados por la fuerza bruta) y el id_token trae `acr` de nivel 2 tras el segundo factor.
- [x] **T-57** Pantallas de MFA en el tema.
  - Requisitos: RF-24, RNF-02, RNF-09.
  - Archivos: `web/idp-theme/src/login/` (páginas de alta y uso de TOTP y passkey, error de WebAuthn, selección de método y códigos de recuperación, más sus pruebas).
  - Dependencias: T-09, T-56.
  - Hecho cuando: se cumplen los CA de RF-24 (sobre `AuthLayout`, sin violaciones de CSP con `img-src data:`, `one-time-code`, códigos copiables sin recursos externos, Vitest con `kcContext` simulado).
- [x] **T-11** CI: job `idp-theme` e imagen de Keycloak.
  - Requisitos: RNF-07, RNF-08.
  - Archivos: `.github/workflows/ci.yml`.
  - Dependencias: T-05, T-09.
  - Hecho cuando: el job nuevo (acciones fijadas por SHA, Temurin 21, Node 22) genera el JAR e `imagenes` construye `infra/keycloak.Dockerfile`; el resto de jobs no cambia.
  - Estado: **hecha**: la CI de `main` (con el job `idp-theme` y la imagen de Keycloak) salió en verde en GitHub (confirmado por el usuario el 21-12-2026).
- [x] **T-12** Revisión del supervisor del incremento 1. Resultado: **APROBADO** en la segunda ronda.
  - Se cambió el flujo del realm a un único nivel 2 (contraseña y segundo factor juntos; detalle en RF-23), porque con dos niveles se podía cambiar la contraseña sin segundo factor.
  - Avisos: un realm ya importado con el flujo anterior hay que borrarlo para que se importe el corregido. Un cliente con un flujo propio quedaría fuera de la MFA.
  - Requisitos: RF-02 a RF-05, RNF-02, RNF-04, RNF-07 a RNF-09.
  - Archivos: ninguno (revisión).
  - Dependencias: T-05 a T-11.
  - Hecho cuando: hay informe `APROBADO` o `CAMBIOS REQUERIDOS`.

Notas de la implementación del incremento 1 y de T-54 (pendiente la revisión de T-12):

- Corrección tras la primera revisión de T-12 (MFA eludible): el flujo del navegador tiene un solo nivel (contraseña y segundo factor juntos, `acr` 2), la contraseña directa se deniega en todo el realm, `admin-cli` y `security-admin-console` quedan deshabilitados y el gateway aplica `idp-login` a todos los POST del realm. Sustituye a los dos niveles separados que describen RF-23 y plan.md. Un realm ya importado no cambia: hay que borrarlo (o borrar la base `keycloak`) para que se vuelva a importar.
- El escáner tiene una excepción autorizada por el usuario para la lista de tipos de factor del realm (`.githooks/lib/leak-rules.mjs`).

- T-54: sale bien (`poc.md`, «Ampliación por MFA»).
- T-06: el registro sigue abierto en el realm; A-01 continúa sin decidir.
- T-09: A-05 aplicado con la opción recomendada (la cuenta bloqueada responde como una credencial errónea); pendiente de que el usuario lo confirme.
- T-10: el máximo de 128 se añadió a `meetsPasswordPolicy` para que la web coincida con la API y el realm.
- T-11: escrito; sin ejecutar en GitHub.

## 2. API: modos, OIDC y perfil local

- [x] **T-13** Modos de autenticación y `GET /api/auth/options`.
  - Requisitos: RF-06.
  - Archivos: `Common/Options.cs` (`AuthOptions.Mode`, `ReauthMinutes`, `OidcOptions`, `IdpAdminOptions`), `Program.cs` (validación condicionada), `Auth/AuthModeFilter.cs` (nuevo), `Auth/AuthEndpoints.cs`, `Account/AccountEndpoints.cs`.
  - Dependencias: T-12.
  - Hecho cuando: la tabla de RF-06 se cumple por modo; un modo desconocido impide arrancar; en `local` no se valida la configuración de OIDC.
- [x] **T-14** Migración `OidcSessions`.
  - Requisitos: RF-08, RF-12, RF-14, RF-15, RNF-10.
  - Archivos: `Auth/User.cs` (`IdpDisabledAt`, `RefreshToken.IdpSessionId`, `ReauthenticatedAt`), entidad `IdpUserDeletion`, `Data/SomosCotorraDbContext.cs`, `Data/Migrations/*_OidcSessions*.cs` y snapshot (`dotnet tool restore` y `dotnet ef migrations add OidcSessions --project api/src/SomosCotorra.Api`), `Auth/TokenService.cs` (copiar los campos al rotar).
  - Dependencias: T-13.
  - Hecho cuando: la migración solo añade columnas nulables y la tabla `IdpUserDeletions`; la rotación conserva `IdpSessionId` y `ReauthenticatedAt` (prueba).
- [x] **T-15** Cliente de la Admin API y su doble.
  - Requisitos: RF-10, RF-13, RF-14, RF-15, RF-16, RNF-03.
  - Archivos: `Auth/Idp/IIdpAdminClient.cs`, `Auth/Idp/KeycloakAdminClient.cs` (nuevos), `Program.cs` (registro), `Support/FakeIdpAdmin.cs` (nuevo).
  - Dependencias: T-13.
  - Hecho cuando: el token `client_credentials` se cachea hasta su caducidad, hay tope de tiempo por llamada, los logs solo llevan IDs y el doble registra las llamadas para las pruebas.
- [x] **T-16** Manejador OIDC y `GET /api/auth/oidc/start`.
  - Requisitos: RF-07, RNF-01, RNF-04, RNF-08.
  - Archivos: `SomosCotorra.Api.csproj` (`Microsoft.AspNetCore.Authentication.OpenIdConnect` alineado con 10.0.16), `Program.cs`, `Auth/Oidc/OidcEndpoints.cs`, `Auth/Oidc/ReturnTo.cs` (nuevos), `Invites/InviteEndpoints.cs` (`PeekAsync`).
  - Dependencias: T-13, T-14.
  - Hecho cuando:
    - se cumplen los CA de RF-07 (S256, comprobado en la petición PAR mientras se mantenga PAR, A-06; sin redirección abierta; invitación sin consumir; `reauth` sin cookie a `/login?error=session`);
    - las cookies de correlación y nonce son `Lax` con `Path=/api/auth/oidc`;
    - **`redirect_uri` sale de la configuración** (`Oidc:RedirectUri`, fijado en `ProtocolMessage.RedirectUri`) y no del `Host`, que el gateway no reenvía (`poc.md`, «Otros hallazgos», 2);
    - el `SignInScheme` que exige el manejador está resuelto sin emitir cookies (hallazgo 4).
- [x] **T-17** Callback, sesión propia y alta del perfil local.
  - Requisitos: RF-08, RF-09, RNF-01.
  - Archivos: `Auth/Oidc/OidcCallback.cs`, `Auth/Oidc/LocalProfile.cs` (nuevos), `Auth/AuthEndpoints.cs` (`StartSessionAsync` con `idpSessionId` y `RegistrationLockKey` como `internal`).
  - Dependencias: T-15, T-16.
  - Hecho cuando: se cumplen los CA de RF-08 y RF-09: sesión con `sub` local; rechazo de `iss`, `aud`, nonce o firma inválidos; primer usuario; `invite_required`; concurrencia con una sola invitación y con el mismo `sub`; `account_conflict` sin vincular; `MemberJoined`.
- [x] **T-58** Verificación del segundo factor en el callback.
  - Requisitos: RF-25, RF-12.
  - Archivos: `Auth/Oidc/OidcCallback.cs`, `Program.cs` (`acr_values` siempre en `oidc`, sin opción para desactivarlo), `Support/FakeOidcProvider.cs` (`acr` de nivel 2 por defecto, omisible para las pruebas negativas), `OidcTests.cs`.
  - Dependencias: T-17, T-54 (P14).
  - Hecho cuando: se cumplen los CA de RF-25 en los cuatro propósitos (entrada, registro, `reauth` y `update_password`), con pruebas de las seis categorías.
- [x] **T-18** Cierre de sesión y cierre de todas las sesiones con Keycloak.
  - Requisitos: RF-10.
  - Archivos: `Auth/AuthEndpoints.cs` (`Logout`), `Account/AccountEndpoints.cs` (`LogoutAll`).
  - Dependencias: T-15, T-17.
  - Hecho cuando: se cumplen los CA de RF-10, incluida la Admin API caída (204 y aviso sin correo).
- [x] **T-19** Soporte de pruebas OIDC y helper de sesión.
  - Requisitos: RNF-07.
  - Archivos: `Support/FakeOidcProvider.cs`, `Support/OidcFlow.cs` (nuevos), `Support/ApiFactory.cs` (`SignInAsync`; `CreateUserAsync` lo usa), `EndpointMapTests.cs`.
  - Dependencias: T-16.
  - Hecho cuando: el flujo completo se ejecuta en una prueba sin Keycloak; la suite existente sigue en verde con `CreateUserAsync` sin pasar por `/api/auth/login`; `EndpointMapTests` incluye `/api/auth/options`, `/api/auth/oidc/start` y `/api/auth/oidc/callback`.
- [x] **T-20** Pruebas de modos, OIDC y cierre de sesión.
  - Requisitos: RF-06 a RF-10, RNF-01, RNF-03, RNF-04.
  - Archivos: `OidcTests.cs`, `AuthModeTests.cs` (nuevos).
  - Dependencias: T-17 a T-19.
  - Hecho cuando: cubren las seis categorías y los CA citados, incluidos los logs sin correo, código ni id_token (`CaptureLoggerProvider`) y la política `auth` en `start`; `dotnet test` en verde.
- [x] **T-21** Revisión del supervisor del incremento 2. Resultado: aprobado en la segunda ronda (según informó la sesión principal).
  - Requisitos: RF-06 a RF-10, RNF-01, RNF-03, RNF-04, RNF-07.
  - Archivos: ninguno (revisión).
  - Dependencias: T-13 a T-20.
  - Hecho cuando: hay informe del supervisor.

Notas de la implementación del incremento 2 (pendiente la revisión de T-21):

- Verificado con el doble de Keycloak de las pruebas (`FakeOidcProvider`, con PAR y sin él), no con un Keycloak real: `dotnet build api/SomosCotorra.slnx` sin avisos y `dotnet test api/SomosCotorra.slnx` en verde, con Docker.
- `Auth:Mode` se resuelve al resolver las opciones y no al registrar los servicios (el esquema OIDC se añade a `AuthenticationOptions` solo si el modo no es `local`): leerlo antes de `Build()` no ve la configuración que añade `WebApplicationFactory`. La validación de `Oidc` e `IdpAdmin` es igual (`Auth/Oidc/OidcOptionsValidators.cs`).
- El manejador OIDC borra por defecto `acr`, `aud` e `iss` del principal; se vacía `ClaimActions` para poder leer `acr`, `sid` y `auth_time`. `SignInScheme` es el de JwtBearer (nunca se usa: el callback termina con `HandleResponse`).
- Desviación: el callback lo atiende el manejador en el middleware de autenticación, antes del limitador, así que la política `auth` no se aplica al callback real (sí a `start` y al endpoint de `/callback` que existe para el mapa de rutas). El gateway aplica su límite global por IP, y el callback exige estado, cookies de correlación y un código de un solo uso.
- Alcance de `reauth` y `update_password` en este incremento: el callback comprueba dueño de la familia, `acr` de nivel 2 y (en `reauth`) `auth_time`, y `reauth` marca `ReauthenticatedAt`. Falta el claim `rat` y la reautenticación exigida en correo y borrado (T-22, T-24, T-25). `update_password` no cambia ni revoca nada todavía (T-23): redirige con `?password=error`.
- `PUT /api/me/email` y `POST /api/auth/delete-account` siguen pidiendo la contraseña en `oidc` (T-24 y T-25); `POST /api/auth/password` y `register`/`login` dan 404 en `oidc`.
- El cliente de la Admin API implementa toda la interfaz de T-15 con pruebas con un servidor HTTP simulado; solo se usan hoy `LogoutSessionAsync` y `LogoutUserAsync`. Sin verificar contra Keycloak 26.8.2 real.
- A-01 (registro abierto) sin tocar: la API no registra por Keycloak; un usuario nuevo solo entra por invitación (o el primero).

## 3. API: cuenta y reconciliación

- [x] **T-22** Claim `rat` y reautenticación reciente.
  - Requisitos: RF-12.
  - Archivos: `Auth/TokenService.cs` (`CreateAccessToken` con `reauthenticatedAt`; `RotateAsync` lo devuelve), `Auth/AuthEndpoints.cs` (`Refresh`), `Auth/RecentAuth.cs` (nuevo), `Common/ApiResults.cs` (`Forbidden` con extensiones), `Auth/Oidc/OidcCallback.cs` (`reauth`).
  - Dependencias: T-21.
  - Hecho cuando: se cumplen los CA de RF-12 (403 con `reauth: true`, nunca 401; `auth_time` anterior no marca nada).
- [x] **T-23** Cambio de contraseña con `UPDATE_PASSWORD`.
  - Requisitos: RF-11.
  - Archivos: `Auth/Oidc/OidcCallback.cs`.
  - Dependencias: T-22.
  - Hecho cuando: se cumplen los CA de RF-11: dos sesiones, la otra cae; `cancelled` no revoca nada; un `sub` ajeno no cambia nada.
- [x] **T-24** Cambio de correo en modo `oidc`.
  - Requisitos: RF-13, RNF-03.
  - Archivos: `Account/AccountEndpoints.cs` (`ChangeEmail`).
  - Dependencias: T-22.
  - Hecho cuando: se cumplen los CA de RF-13; en `local` y `dual` las pruebas existentes de `AccountTests` siguen en verde.
- [x] **T-25** Borrado de cuenta con baja en Keycloak y outbox.
  - Requisitos: RF-14.
  - Archivos: `Account/AccountEndpoints.cs` (`DeleteAccount`), `Auth/Idp/IdpDeletionService.cs` (nuevo), `Program.cs` (servicio en segundo plano).
  - Dependencias: T-22.
  - Hecho cuando: se cumplen los CA de RF-14 (vínculo borrado, outbox, Admin API caída y recuperación, Owner sin encolar y nuevo registro con `Guid` nuevo); la anonimización existente no cambia.
- [x] **T-26** Reconciliación con Keycloak.
  - Requisitos: RF-15.
  - Archivos: `Auth/Idp/IdpReconciliationService.cs` (nuevo), `Auth/SessionValidator.cs`, `Auth/TokenService.cs` (`IdpDisabledAt`), `Program.cs`.
  - Dependencias: T-21.
  - Hecho cuando: se cumplen los CA de RF-15, incluida la salvaguarda (listado vacío o con el 50 % ausente: nadie pierde la sesión) y `DeleteOrphans=false`.
- [x] **T-59** Gestión de la MFA en la API.
  - Requisitos: RF-26, RNF-03.
  - Archivos: `Account/MfaEndpoints.cs` (nuevo), `Auth/Idp/IIdpAdminClient.cs` y `KeycloakAdminClient.cs` (`ListCredentialsAsync`, `DeleteCredentialAsync`), `Auth/Oidc/OidcEndpoints.cs` (`action=configure_totp|webauthn_register|recovery_codes`), `Program.cs`, `EndpointMapTests.cs`, `MfaTests.cs` (nuevo).
  - Dependencias: T-22, T-58.
  - Hecho cuando: se cumplen los CA de RF-26 de la API (sin secretos en `GET`, 404 si la credencial es ajena, 403 sin reautenticación, 409 al quitar el último factor obligatorio, stamp rotado y otras sesiones revocadas), con las seis categorías.
- [x] **T-27** Pruebas de cuenta y reconciliación.
  - Requisitos: RF-11 a RF-15, RNF-03.
  - Archivos: `OidcAccountTests.cs`, `IdpReconciliationTests.cs` (nuevos).
  - Dependencias: T-23 a T-26.
  - Hecho cuando: cubren las seis categorías (`Support/FixedTime.cs` para los plazos) y los logs sin correo; `dotnet test` en verde.
- [x] **T-28** Revisión del supervisor del incremento 3. Resultado: aprobada; el incremento está commiteado.
  - Requisitos: RF-11 a RF-15.
  - Archivos: ninguno (revisión).
  - Dependencias: T-22 a T-27.
  - Hecho cuando: hay informe del supervisor.

Notas de la implementación del incremento 3 (pendiente la revisión de T-28):

- Verificado con los dobles (`FakeOidcProvider` y `FakeIdpAdmin`), no con un Keycloak real: `dotnet build api/SomosCotorra.slnx` sin avisos y `dotnet test api/SomosCotorra.slnx` en verde con Docker. **Sin verificar contra Keycloak 26.8.2 real:** `GET/DELETE /users/{id}/credentials/{id}` (forma de `credentialData` de los códigos de recuperación, `remainingCodes`), `kc_action_status` en el callback, que `kc_action=webauthn-register` y `CONFIGURE_RECOVERY_AUTHN_CODES` abran la pantalla esperada, que `max_age=0` con `kc_action` conserve el `sid`, `createdTimestamp` en el listado, el `PUT` parcial del correo y los permisos de la cuenta de servicio (`view-users`/`manage-users`).
- T-22: `rat` (segundos Unix, número) solo si `ReauthenticatedAt` cae dentro de `Auth:ReauthMinutes`. `RecentAuth` (403 con `reauth: true`, nunca 401) rechaza también un `rat` futuro (más de 30 s) o ilegible.
- T-23: `kc_action_status` solo cuenta si es `success` (sin distinguir mayúsculas); `cancelled` da `?password=cancelled` y cualquier otro valor o su ausencia, `?password=error`, sin cambiar nada. Lo local va primero (stamp, familias, SignalR) y las sesiones de Keycloak después, en mejor esfuerzo: si la Admin API falla, el cambio sigue valiendo y queda un aviso con IDs. Se conservan la `sid` de la familia y la del id_token.
- T-59: las acciones `configure_totp`, `webauthn_register` y `recovery_codes` usan el propósito `mfa_action` (dueño y familia como `update_password`, `max_age=0`, sin revocar nada ni marcar reautenticación) y redirigen con `?mfa=done|cancelled|error`. Se traducen a `CONFIGURE_TOTP`, `webauthn-register` y `CONFIGURE_RECOVERY_AUTHN_CODES`.
- T-59, sesión actual al quitar un factor: la cookie de refresh no viaja a `/api/me/mfa` (su ruta es `/api/auth`), así que la sesión que se conserva es la familia cuya `ReauthenticatedAt` coincide con el `rat` del token que autoriza la petición. Si no hay ninguna, se revocan todas.
- T-24: en `oidc` el correo no pide contraseña; orden de RF-13. Un 409 de Keycloak da 409 genérico, otro fallo da 503 y un usuario sin vínculo da 409.
- T-25: el vínculo y la outbox se escriben dentro de la transacción del borrado, en cualquier modo. En modo `local` no se intenta la baja ni corre el servicio: las filas esperan a un modo con Keycloak.
- T-26: `IdpDisabledAt` se comprueba ya en `RotateAsync`, `SessionValidator` (también el hub) y `Login` (misma respuesta que una credencial errónea); el callback ya lo hacía. Los valores por defecto de `Oidc:ReconcileMinutes` (5) y `Oidc:MaxMissingRatio` (0,1) se alinearon con RF-15 (el incremento 2 los dejó en 15 y 0,5). Los usuarios de Keycloak sin fecha de alta (`createdTimestamp`) no cuentan como huérfanos, y sin ningún vínculo local nunca se borra un huérfano.
- Cambios de interfaz: `IIdpAdminClient` gana `ListCredentialsAsync` y `DeleteCredentialAsync`; `IdpUser` gana `CreatedAt` e `IdpAdminException`, `Status`.
- Pendiente de otros incrementos: nada de la web (T-33 a T-35, T-61) enlaza todavía con `update_password` ni con las acciones de MFA.

## 4. Migración de cuentas

- [x] **T-29** Análisis del hash de Identity v3.
  - Requisitos: RF-16.
  - Archivos: `Auth/Idp/IdentityV3Hash.cs`, `api/tests/SomosCotorra.Api.Tests/IdentityV3HashTests.cs` (nuevos).
  - Dependencias: T-28. Si la PdC falló en P4, la alternativa elegida por el usuario en T-04.
  - Hecho cuando: hay pruebas de SHA-512 (con `PasswordHasher<User>`), SHA-256, v2, base64 inválido, hash truncado y sal vacía, y la conversión a `secretData` y `credentialData` coincide con lo que aceptó Keycloak en la PdC.
- [x] **T-30** Subcomando `idp-migrate`.
  - Requisitos: RF-16, RF-20, RNF-03, RNF-10.
  - Archivos: `Auth/Idp/IdpMigrationCommand.cs` (nuevo), `Program.cs` (despacho antes de `WebApplication.CreateBuilder`, `Program.cs:27`).
  - Dependencias: T-15, T-29.
  - Hecho cuando: funcionan `--dry-run`, `--sync` (rechazado en `oidc`), `--verify`, `--registration on|off` y `--report-local-gaps`; la salida solo tiene IDs y totales; el código de salida es distinto de 0 ante fallos o huecos; no se migran los usuarios borrados.
- [x] **T-60** Subcomandos `idp-admin` y recuento de MFA.
  - Requisitos: RF-27, RF-16, RNF-03.
  - Archivos: `Auth/Idp/IdpAdminCommand.cs` (nuevo), `Program.cs` (despacho), `Auth/Idp/IdpMigrationCommand.cs` (recuento de MFA en `--verify`), `IdpAdminCommandTests.cs` (nuevo).
  - Dependencias: T-30, T-59.
  - Hecho cuando: se cumplen los CA de `mfa-reset` en RF-27 (borra los segundos factores, rota el stamp y revoca las sesiones; sin correos en la salida) y `--verify` informa de la MFA sin fallar por su ausencia.
  - `mfa-reset` borra **todas** las credenciales de segundo factor: TOTP (`otp`), passkeys (`webauthn`) **y códigos de recuperación** (`recovery-authn-codes`). El flujo del realm solo obliga a dar de alta TOTP si no queda ninguna: con los códigos sin borrar, la cuenta seguiría entrando con ellos. La prueba comprueba los tres tipos.
  - También **cierra las sesiones de SSO del usuario en Keycloak** (RF-27): con una sesión de SSO viva con `acr` 2 no se le pediría dar de alta otro factor. Orden local: refresh revocados, stamp rotado y una última revocación (un refresh en vuelo no emite un JWT con el stamp nuevo ni deja familia activa).
- [x] **T-64** Cierre de todas las sesiones en el corte (`idp-admin revoke-all-sessions`). (El paso en `infra/PRODUCCION.md` va en T-63.)
  - Requisitos: RF-20, RF-27, RNF-06 (decisión 14 del usuario).
  - Archivos: `Auth/Idp/IdpAdminCommand.cs` (subcomando `revoke-all-sessions`), `IdpAdminCommandTests.cs`, `infra/PRODUCCION.md` (paso del corte, en T-63).
  - Dependencias: T-60.
  - Hecho cuando:
    - sin `--yes` no cambia nada;
    - con `--yes` rota el stamp de todos los usuarios activos y revoca todas las familias de refresh por lotes;
    - todos los refresh previos fallan y todos los JWT previos dan 401;
    - una segunda ejecución no falla;
    - la salida solo da totales;
    - la guía lo sitúa antes del `up -d api` del corte, cuyo reinicio cierra el hub;
    - pruebas de las seis categorías.
- [x] **T-31** Pruebas contra un Keycloak real.
  - Requisitos: RF-05, RF-16, RNF-07.
  - Archivos: `api/tests/SomosCotorra.Api.Tests/KeycloakRealTests.cs` (nuevo; patrón de `LiveKitRealTests.cs`), realm de prueba en los recursos de las pruebas.
  - Dependencias: T-30.
  - Hecho cuando: se cumplen los CA de RF-16 (login con los hashes importados SHA-512 y SHA-256, rechazo con otra contraseña, segunda ejecución sin cambios y `--verify` sin huecos) y los vectores de RF-05 dan el mismo resultado en Keycloak; la contraseña directa solo está habilitada en el realm de prueba.
- [x] **T-32** Revisión del supervisor del incremento 4. Resultado: aprobada; el incremento está commiteado.
  - Requisitos: RF-05, RF-16.
  - Archivos: ninguno (revisión).
  - Dependencias: T-29 a T-31.
  - Hecho cuando: hay informe del supervisor.

Notas de la implementación del incremento 4 (pendiente la revisión de T-32):

- **Estado:** T-29, T-30, T-60, T-64 y T-31 hechas y verificadas con `dotnet test api/SomosCotorra.slnx` (los números van en el informe de la sesión). T-32 (supervisor) sin hacer. Falta en T-63 el paso del corte en `infra/PRODUCCION.md`.
- **Archivos:** `Auth/Idp/{IdentityV3Hash,KeycloakEmailRules,IdpCommandHost,IdpMigrationCommand,IdpAdminCommand}.cs`, ampliaciones de `IIdpAdminClient`/`KeycloakAdminClient` (`CreateMigratedUserAsync`, `SyncMigratedUserAsync`; `UpdateUserAsync` corregido) y el despacho al principio de `Program.cs` (antes de `WebApplication.CreateBuilder`; sin servidor web, sin servicios en segundo plano y sin Redis, MinIO ni LiveKit). Pruebas: `IdentityV3HashTests`, `IdpMigrationCommandTests`, `IdpAdminCommandTests`, `KeycloakRealTests` (con `Support/{SharedKeycloak,KeycloakBrowser,CommandEnv}.cs`) y ampliaciones de `KeycloakAdminClientTests`.
- **Uso (`docker compose run --rm api …`, con `IdpAdmin__*` y `ConnectionStrings__Default` del entorno de la API):**
  - `idp-migrate --dry-run` (no escribe nada; lista por ID los correos que Keycloak rechazaría, los conflictos y los hashes inservibles);
  - `idp-migrate` (migra; idempotente); `idp-migrate --sync` (sobrescribe contraseña, correo y nombre con lo local; rechazado con `Auth:Mode=oidc`);
  - `idp-migrate --verify` (huecos, y recuento de MFA que no falla); `idp-migrate --registration on|off [--dry-run]`;
  - `idp-migrate --report-local-gaps [--since <fecha ISO 8601>]`;
  - `idp-admin mfa-reset <id local del usuario>` e `idp-admin revoke-all-sessions --yes` (sin `--yes` no cambia nada y sale con 64).
  - Códigos de salida: 0 bien; 1 queda trabajo manual (huecos, conflictos, «requiere alternativa», usuario sin vínculo); 2 fallo de ejecución (Keycloak o la base de datos no responden, configuración incompleta, 403 al cambiar el registro); 64 uso incorrecto o petición rechazada.
  - La salida solo lleva totales, IDs internos y motivos fijos (`formato-v2`, `sin-hash`, `base64-invalido`, `correo-rechazado`, `sin-vinculo`, `no-existe-en-keycloak`, `deshabilitado-en-keycloak`, `sin-contrasena-en-keycloak`, `sin-hash-local`, `contrasena-cambiada-en-keycloak`…); nunca correos, hashes, contraseñas ni mensajes de excepción.
- **Decisiones de diseño tomadas:**
  - `idp-migrate` y `idp-admin` valen en cualquier modo (también `local`, que es lo que permite ensayar antes del corte); solo `--sync` se niega en `oidc`. Validan ellos mismos `IdpAdmin:*` porque el validador de opciones no corre fuera del servidor web ni en `local`.
  - Un hash de Identity v3 se acepta con los mismos mínimos que Identity al verificar (sal y clave de 16 bytes o más); PRF 0, 1 y 2 se traducen a `pbkdf2`, `pbkdf2-sha256` y `pbkdf2-sha512`.
  - Un usuario sin vínculo y sin hash utilizable es «requiere alternativa» (no se crea sin contraseña); un 400 de Keycloak al crear lo pasa a «correo-rechazado» y un 409 a conflicto. Tras 5 fallos seguidos de Keycloak se aborta (salida 2).
  - `--sync` sin hash local (cuenta nacida en Keycloak) sincroniza correo y nombre y no envía credencial.
  - `--report-local-gaps` lista los vinculados sin hash local y los que cambiaron la contraseña en Keycloak: la referencia es `--since` o, por defecto, la fecha de creación del usuario de Keycloak más un minuto (la contraseña importada nace con él).
  - `mfa-reset` borra `otp`, `webauthn`, `webauthn-passwordless` y `recovery-authn-codes` (nunca la contraseña ni tipos desconocidos), rota el stamp, revoca los refresh y **cierra además las sesiones de SSO del usuario en Keycloak** (no está en RF-27: con una sesión de SSO viva con `acr` 2 no se le pediría dar de alta otro factor). Si falla el borrado de factores no toca nada local; si falla solo el cierre de sesiones de Keycloak sale con 1 y lo avisa.
  - `revoke-all-sessions --yes` rota el stamp con una sola sentencia SQL por lote de 200 (`gen_random_uuid()`, un sello distinto por usuario) y revoca los refresh por lotes; no llama a Keycloak (en el corte aún no tiene sesiones).
- **Resultados de T-31 contra Keycloak 26.8.2 real** (imagen oficial con el mismo digest que `infra/keycloak.Dockerfile`, realm de `infra/keycloak/realm-cotorra.json` con `loginTheme` quitado, `sslRequired` y fuerza bruta desactivados y un flujo de contraseña directa y un cliente `cotorra-test-direct` solo en el realm de prueba; el del repositorio sigue denegándola y una prueba lo comprueba; el tema propio no se carga, las pantallas son las del tema por defecto):
  - Hashes importados SHA-512 (ASCII, con ñ, € y emoji, y 128 caracteres), SHA-256 (100 000 y 10 000 iteraciones) y SHA-1: la contraseña original entra, otra se rechaza (400 `invalid_grant`, no 401), Keycloak rehashea a Argon2 sin cambiar `createdDate`, y la segunda ejecución no crea nada ni cambia el id de la credencial; `--verify` da 0 huecos. Cambiar la contraseña por la Admin API **sí** cambia `createdDate` (cierra el punto pendiente de P4 y valida `--report-local-gaps`).
  - `acr` = `"2"`, `sid`, `auth_time`, `display_name`, `cotorra_user_id` y `email_verified` en el id_token. Con `max_age=0` y `kc_action=UPDATE_PASSWORD`: reautenticación completa (contraseña y TOTP), mismo `sid`, `auth_time` posterior, `acr` 2 y `kc_action_status=success` (o `cancelled` al cancelar). **Matiz:** `max_age=0` se compara en segundos; si la última autenticación fue en el mismo segundo no pide reautenticar (no afecta a personas, sí a pruebas rápidas).
  - Keycloak rechaza reutilizar un código TOTP ya usado.
  - `kc_action=webauthn-register` abre `login-webauthn-register` (JavaScript de `registerByWebAuthn`; completar la passkey exige un autenticador y se verifica en las e2e/manual) y `CONFIGURE_RECOVERY_AUTHN_CODES` abre `login-login-recovery-authn-code-config` y, al confirmar, crea la credencial con `credentialData` `{"algorithm":"SHA-512","totalCodes":12,"remainingCodes":12}`; el listado de credenciales no trae `secretData`.
  - Admin API: `GET`/`DELETE /users/{id}/credentials/{id}` como asumía el código (404 al borrar una inexistente: idempotente); `createdTimestamp` en el listado; `/users` pagina por **nombre de usuario** (no por alta), sin repetidos, y no incluye la cuenta de servicio; `DELETE /sessions/{sid}` y `POST /users/{id}/logout` (404 si no existen); la búsqueda por correo no distingue mayúsculas; `PUT` parcial de correo conserva atributos y `emailVerified`; correo duplicado, 409.
  - Permisos de la cuenta de servicio (`view-users`, `manage-users`, `query-users`): `PUT` del realm 403 (A-04 sigue abierta: `--registration` sale con 2 y lo explica), `/clients`, `/roles`, `/events`, `/authentication/flows` y `/client-scopes` 403; `GET` del realm raíz, `/groups` y `/users/count` 200.
  - **Discrepancia corregida:** `UpdateUserAsync(id, null, displayName)` fallaba con 400 (`error-user-attribute-required` para el correo: un `PUT` con `attributes` sin correo no vale). Ahora lee el usuario y reenvía correo, nombre de usuario y todos los atributos. Nada de la API lo usa hoy (solo el correo), pero queda probado.
  - **Discrepancia corregida:** la regla local de correos de `--dry-run` se había supuesto más estricta (ASCII) que la de Keycloak, que acepta comillas, caracteres de U+0080 a U+FFFF (no emojis) y dominios internacionales, y rechaza guiones al principio o final de etiqueta, `_` en el dominio, puntos dobles y partes locales de más de 64 caracteres o correos de más de 254. `KeycloakEmailRules` sigue ese comportamiento medido (una prueba compara 78 casos con Keycloak real; al actualizar Keycloak hay que repetirla).
  - Logs: el cliente de producción de la Admin API no deja correos ni identificadores en los logs de la API (HttpClient ya oculta la query).
- **Ajustes tras la revisión:** `revoke-all-sessions` y `mfa-reset` revocan los refresh antes de rotar el stamp (más una revocación final); sin mínimo de iteraciones en `IdentityV3Hash` (se mantiene como Identity); si la base de datos falla al vincular, `idp-migrate` sale con 2, muestra los totales y los IDs creados en Keycloak sin vincular (reejecutar los vincula) y solo el tipo de la excepción; un 400 de Keycloak al crear es `correo-rechazado` solo si su `field` es `email`/`username` (real: `field=email`, `error-invalid-email`) y si no `creacion-rechazada` (el cliente solo conserva `field` y `errorMessage` si son identificadores fijos). Keycloak 26.8.2 no valida la credencial importada: un algoritmo desconocido se acepta y un JSON roto da 500 (cuenta como fallo, no como correo).
- **Guarda de la credencial importada (T-30):** Keycloak 26.8.2 acepta una credencial importada vacía o con un algoritmo inventado y deja al usuario sin poder entrar. `IdentityV3Hash` solo se construye con `TryParse` (constructor privado) e `IdpImportedPassword.IsValid()` exige JSON con valor y sal en base64 de 16 bytes o más, algoritmo `pbkdf2`/`pbkdf2-sha256`/`pbkdf2-sha512` e iteraciones de 1 a `int.MaxValue`; `KeycloakAdminClient` lanza `InvalidOperationException` (sin valores) antes de enviar nada y la migración lo trata como `credencial-invalida` («requiere alternativa»; no crea ni sobrescribe la credencial). Probado con 20 casos degenerados y con que todo lo recibido por el doble es reanalizable.\n- **No verificado:** que `idp-migrate` corra en la imagen de producción con la configuración real (solo se probó el ejecutable de la solución con variables de entorno); el tema propio en las pantallas de `kc_action`; completar el registro de una passkey (necesita autenticador); Keycloak con PostgreSQL y `start --optimized` (las pruebas usan `start-dev` con la base interna).

## 5. Web y e2e

- [x] **T-33** Modo en la web y páginas de entrada, registro e invitación.
  - Requisitos: RF-17.
  - Archivos: `src/api/client.ts` (`authApi.options`), `src/auth/AuthContext.tsx` (`mode`), `src/auth/oidc.ts` (nuevo), `src/pages/AuthPages.tsx` (rama `oidc` sobre `AuthLayout`; `invite_required` enlaza a `/register`).
  - Dependencias: T-21, T-53.
  - Hecho cuando: se cumplen los CA de RF-17; en `local` las pruebas existentes de `AuthPages.test.tsx` pasan sin cambios.
- [x] **T-34** Configuración de usuario en modo `oidc`.
  - Requisitos: RF-18.
  - Archivos: `src/account/AccountSection.tsx`, `src/account/DangerZoneSection.tsx`, `src/account/ReauthGate.tsx` (nuevo), `src/api/session.ts` (helper de `rat` junto a `tokenExpiry`), `src/api/client.ts` (`accountApi`).
  - Dependencias: T-28, T-33.
  - Hecho cuando: se cumplen los CA de RF-18 (sin `rat`, «Confirmar identidad» y sin envío; un 403 con `reauth` no cierra la sesión; `?password=` se anuncia y se limpia; ningún dato personal guardado en el navegador).
- [x] **T-35** Pruebas de Vitest de la web en modo `oidc`.
  - Requisitos: RF-17, RF-18.
  - Archivos: `src/pages/AuthPages.test.tsx`, `src/auth/oidc.test.ts`, `src/account/ReauthGate.test.tsx` (nuevos o ampliados), `src/pages/UserSettingsPage.test.tsx`.
  - Dependencias: T-33, T-34.
  - Hecho cuando: cubren los dos modos, incluido que `/login` en `oidc` muestra «Entrar» y no navega sola (decisión 10 del usuario); `npm run build`, `npm run lint` y `npm test` están en verde.
- [x] **T-61** Sección «Seguridad» en la configuración de usuario.
  - Requisitos: RF-26, RF-28, RF-18.
  - Archivos: `src/account/SecuritySection.tsx` (nuevo, con sus pruebas), `src/App.tsx` (`/settings/security`), `src/pages/UserSettingsPage.tsx` (menú), `src/api/client.ts` (`mfa`, `deleteMfa`), `src/auth/oidc.ts` (acciones y texto de `mfa_required`).
  - Dependencias: T-34, T-59.
  - Hecho cuando: se cumplen los CA web de RF-26 (métodos listados, botones a `start?action=…`, quitar con `ReauthGate`, sin la sección en `local` ni en `dual`) y, en el escritorio, la passkey se ofrece según el resultado de T-55.
- [x] **T-62** e2e de MFA.
  - Requisitos: RF-23 a RF-27, RNF-07.
  - Archivos: `e2e/support.ts` (generador TOTP RFC 6238 con `node:crypto`, autenticador virtual de Chromium por CDP), `e2e/mfa.spec.ts` (nuevo), `e2e/global-setup.ts` (usuario base con TOTP, porque la MFA es obligatoria).
  - Dependencias: T-36, T-57, T-61, T-60.
  - Hecho cuando: cubren el alta de TOTP en la primera entrada, la entrada con TOTP, un código erróneo, un código de recuperación, el alta y uso de una passkey, quitar un factor con reautenticación y `mfa-reset`; sin dependencias npm nuevas; `npm run test:e2e` en verde.
- [x] **T-36** Helpers de e2e con el tema real.
  - Requisitos: RNF-07.
  - Archivos: `e2e/support.ts` (`registrarConKeycloak`, `entrarConKeycloak`), `e2e/global-setup.ts`.
  - Dependencias: T-09, T-33.
  - Hecho cuando: el usuario base y los usuarios de cada prueba se crean a través del tema en modo `oidc` y las e2e que no tocan la autenticación pasan sin cambios.
- [x] **T-37** e2e de sesión, perfil y Keycloak.
  - Requisitos: RF-08 a RF-14, RF-17, RF-18, RNF-06.
  - Archivos: `e2e/sesion.spec.ts`, `e2e/perfil.spec.ts`, `e2e/keycloak.spec.ts` (nuevo), `README.md` (cómo ejecutar las e2e con `AUTH_MODE=oidc`).
  - Dependencias: T-36, T-34.
  - Hecho cuando: cubren registro con invitación, `invite_required`, el indicador del tema, cambio de contraseña y entrada con la nueva, reautenticación para el correo y el borrado, y cierre de sesión que pide de nuevo la contraseña; `npm run test:e2e` en verde con el stack en `oidc`.
- [x] **T-38** Revisión del supervisor del incremento 5. Resultado: aprobada; el incremento está commiteado.
  - Requisitos: RF-17, RF-18, RNF-07.
  - Archivos: ninguno (revisión).
  - Dependencias: T-33 a T-37.
  - Hecho cuando: hay informe del supervisor.

Notas de la implementación del incremento 5 (pendiente la revisión de T-38):

- **Verificado:** `npm run build`, `npm run lint` y `npm test` en verde (54 archivos, 502 pruebas; antes 426). E2E contra un stack aislado (proyecto compose propio, puertos y secretos propios, Vite en otro puerto con `E2E_PORT` y `VITE_API_TARGET`): `local` 84 pasadas y 16 saltadas (las de Keycloak), `dual` 29 pasadas y 16 saltadas (`acceso`, `sesion`, `perfil`, `flujos`, `invitaciones`, `capturas`, `keycloak` y `mfa`), `oidc` 95 pasadas, 4 saltadas (las del formulario de contraseña de la app) y 1 fallida: `voz.spec.ts:233`, la intermitente ya conocida (pasa aislada; en 4 repeticiones aisladas falló 1). Con `E2E_IDP_ADMIN_COMMAND` definido la de `mfa-reset` corre.
- **Modo en la web (T-33):** `AuthProvider` pide `GET /api/auth/options` al cargar, reintenta una vez y expone `mode` (`local`, `dual`, `oidc`, `loading` o `error`) y `retryMode`. Las páginas de acceso esperan al modo (con error, pantalla con «Reintentar»); un modo desconocido es un error. Sin `mode` (las pruebas que no lo simulan) siguen el flujo de contraseña. `/login` en `oidc` muestra «Entrar» y nunca navega sola. `invite_required` enlaza a `/register`; `/register` en `oidc` pide solo el código de invitación; `/invite/:code` ofrece «Crear cuenta» y «Ya tengo cuenta». Los `?error=` tienen su texto (incluido `mfa_required`, que la API emite) y uno genérico.
- **Reautenticación (T-34):** `ReauthGate.tsx` (componente) y `recentAuth.ts` (`useRecentAuth`, `isReauthRequired`) leen `rat` del access token (`tokenReauthenticatedAt` en `session.ts`; ventana de 5 min menos 10 s, que caduca sola con un temporizador). Sin `rat` se muestra «Confirmar identidad» en lugar del botón que envía (correo, borrado y quitar un factor); un 403 con `reauth: true` solo vuelve a pedirla, sin cerrar la sesión. `?password=` y `?mfa=` se anuncian y se quitan de la URL (`useReturnedResult`). No se guarda nada en el navegador: al volver de Keycloak se escribe de nuevo.
- **Seguridad (T-61):** `/settings/security` y su entrada de menú solo existen en `oidc` (en los demás, redirige a Mi cuenta). Lista los métodos (sin secretos), añade TOTP, passkey y regenera códigos con `start?action=…`, y quita con confirmación y reautenticación; tras quitar renueva el token (la API rota el stamp). En el escritorio no se ofrece la passkey y se explica que se añada desde el navegador (T-55 sin hacer, es el valor por defecto de RF-28). No deja pulsar «Quitar» sobre el único segundo factor (la API sigue mandando con su 409).
- **Añadir un factor no es reautenticación:** el callback de `mfa_action` no marca `ReauthenticatedAt` (T-59), así que tras añadir una passkey hay que pulsar «Confirmar identidad» para poder quitar un método. Es lo que dice la API.
- **e2e (T-36, T-37, T-62):** `e2e/keycloak.ts` (nuevo) tiene el generador TOTP de RFC 6238 con `node:crypto`, el alta y la entrada por el tema, los códigos de recuperación, la reautenticación y el autenticador virtual de Chromium por CDP. `support.ts` detecta el modo (`run.json`), crea los usuarios de cada prueba por Keycloak en `oidc` (en un contexto auxiliar si la prueba no tiene navegador) y triplica el tope de cada prueba. `global-setup.ts` registra o entra con el usuario base por el tema y recuerda los pasos TOTP gastados entre ejecuciones. `keycloak.spec.ts` (9) y `mfa.spec.ts` (7) son nuevas; `sesion`, `perfil` y `flujos` tienen ramas para `oidc`. Documentado en `docs/referencia.md` (E2E con Keycloak).
- **TOTP en las pruebas:** Keycloak rechaza un código ya usado y admite el paso anterior y el siguiente, así que cada cuenta recuerda los pasos gastados y elige uno libre. `max_age=0` se compara en segundos: una prueba que reautentica en el mismo segundo de la entrada no vería la pantalla (`dejarPasarUnSegundo`); una persona no actúa tan rápido.
- **Correcciones tras la revisión (T-38):**
  - `GET /api/auth/options` sale del limitador «auth» (`DisableRateLimiting` en `Auth/AuthEndpoints.cs`): solo revela el modo y lo cubre el límite global del gateway. Login, refresh, logout y `/api/auth/oidc/*` siguen limitados. `EndpointMapTests` anota ahora esa ruta como «disabled». Pruebas nuevas en `AuthTests` (12 peticiones sin 429, no gasta la cuota del login ni del refresh, que siguen dando 429) y en `AuthModeTests` (no gasta la de `start`).
  - Un fallo de `purpose=reauth` o de `action=…` (sub ajeno, sin nivel 2, `auth_time` antiguo, `access_denied` y fallos remotos con el estado legible) ya no va a `/login?error=…`: vuelve a su `returnTo`, siempre por `ReturnTo.Normalize`, con el parámetro fijo `?reauth=error` (`OidcCallback.FailureDestination`, usado también por `OnRemoteFailure` y `OnAccessDenied` de `Program.cs`). Un estado ilegible y los fallos al entrar siguen en `/login?error=…`. La web muestra el aviso en `UserSettingsPage` solo si el valor es exactamente `error` (nunca refleja texto de la URL) y limpia la URL. Se actualizaron las expectativas de `OidcTests`, `OidcAccountTests` y `MfaTests` y hay pruebas nuevas (fallo remoto, destino ajeno, entrada sin reauth). Sin e2e nuevas para esto.
- **Pendiente de otros pasos:** probar el escritorio Tauri (la entrada y las passkeys salen de la ventana o no), una passkey real (solo el autenticador virtual), un lector de pantalla y la CI (los jobs de GitHub no se han ejecutado). Sin cambios en `api/` ni en dependencias.

## 5B. Registro cerrado

- [x] **T-65** Cerrar el registro del realm.
  - Requisitos: RF-03, RF-29.
  - Archivos: `infra/keycloak/realm-cotorra.json` (`registrationAllowed: false`).
  - Dependencias: T-38 y la aprobación de P-01.
  - Hecho cuando: el realm importado desde cero no muestra «Regístrate» ni sirve la página de registro de Keycloak; la guía para cerrar un realm ya importado va en T-42.
- [x] **T-66** `POST /api/auth/oidc/register`: la API crea la cuenta.
  - Requisitos: RF-29, RF-07, RNF-03.
  - Archivos: `Auth/Oidc/OidcRegisterEndpoint.cs` (nuevo), `Auth/Oidc/LocalProfile.cs` (lógica común extraída sin cambiar su comportamiento), `Auth/Idp/IIdpAdminClient.cs` y `KeycloakAdminClient.cs` (`CreateUserWithPasswordAsync` con errores tipados), `Auth/Oidc/OidcEndpoints.cs` (`intent=register` sin `prompt=create`), `Program.cs`, `EndpointMapTests.cs`, `Support/FakeIdpAdmin.cs`.
  - Dependencias: T-65.
  - Hecho cuando: se cumple el orden de RF-29 (validación sin llamadas externas; invitación consumida antes de mirar el correo; 403 genérico; 409 genérico sin gastar la invitación; 400 de política de Keycloak; borrado compensatorio; 201 sin sesión), y en `local` y `dual` da 404.
- [x] **T-67** Pruebas del registro cerrado en la API.
  - Requisitos: RF-29, RNF-03, RNF-07.
  - Archivos: `OidcRegisterTests.cs` (nuevo), `KeycloakRealTests.cs` (crear con contraseña y entrar con alta de TOTP; registro de Keycloak no disponible).
  - Dependencias: T-66.
  - Hecho cuando: seis categorías, incluidos la concurrencia con una invitación de un uso, el primer usuario, que sin invitación no se llama a la Admin API y los logs sin correo ni contraseña; `dotnet test api/SomosCotorra.slnx` en verde.
- [x] **T-68** Formulario de registro de la app en modo `oidc`.
  - Requisitos: RF-29, RF-17, RNF-09.
  - Archivos: `src/pages/AuthPages.tsx` (`OidcRegisterForm` completo, reutilizando el formulario del modo `local` con `PasswordField` y repetición), `src/api/client.ts` (`authApi.oidcRegister`), `src/auth/oidc.ts` (`loginHint` si se aprueba P-02), `src/pages/AuthPages.test.tsx`, `e2e/keycloak.spec.ts` y `e2e/keycloak.ts`.
  - Dependencias: T-66.
  - Hecho cuando: `/register` e `/invite/:code` en `oidc` crean la cuenta y siguen a la primera entrada con TOTP; los errores por campo y los genéricos se muestran bien; Vitest y la e2e están en verde.
- [x] **T-69** Retirar `idp-migrate --registration` (condicionada a P-04).
  - Requisitos: RF-16, RF-20.
  - Archivos: `Auth/Idp/IdpMigrationCommand.cs`, sus pruebas y `docs/referencia.md` si lo menciona.
  - Dependencias: T-66 y la respuesta a P-04.
  - Hecho cuando: la opción no existe y ninguna guía la cita; si el usuario prefiere conservarla, la tarea se cierra sin cambios.
- [x] **T-70** Revisión del supervisor del incremento 5B. Resultado: aprobada en la segunda ronda.
  - Requisitos: RF-29.
  - Archivos: ninguno (revisión).
  - Dependencias: T-65 a T-69.
  - Hecho cuando: hay informe `APROBADO` o `CAMBIOS REQUERIDOS`.

Notas de la implementación del incremento 5B (pendiente la revisión de T-70):

- **Decisiones del usuario aplicadas:** P-01 (alternativa A), P-02 (`login_hint`), P-03 (la invitación se gasta al crear la cuenta) y P-04 (retirar `idp-migrate --registration`). P-05 no se toca (prueba del escritorio a mano).
- **Realm (T-65):** `registrationAllowed: false`. El enlace «Regístrate» del tema ya no depende de `realm.registrationAllowed` (si no, desaparecería): sigue yendo a `/register` de la app. `KeycloakRealTests` comprueba que la página de registro de Keycloak no se sirve. Un realm ya importado se cierra con `-ResetKeycloak` o desde la consola (`infra/DESARROLLO-LOCAL.md`, «Registro cerrado»); la guía de producción (túnel SSH) sigue en T-42.
- **API (T-66):** `Auth/Oidc/OidcRegisterEndpoint.cs` (`POST /api/auth/oidc/register`, solo `oidc`, política `auth`), con el orden de RF-29: validación sin llamadas externas (correo con `MailAddress` y `KeycloakEmailRules`, nombre, contraseña con los `PasswordValidators` de Identity, es decir, la misma política que el registro local y el realm) y después, en una transacción con el bloqueo consultivo, invitación consumida antes de mirar el correo (403 genérico sin invitación y sin ser el primer usuario), 409 genérico por correo local, perfil sin contraseña, `IIdpAdminClient.CreateUserWithPasswordAsync`, vínculo y commit; 201 con `{}` y sin sesión. 409 de Keycloak = el mismo 409; 400 de política = 400 en `password`; 400 de correo = 400 en `email`; el resto = 503. Si algo falla tras crear en Keycloak (vínculo, miembro, commit, cancelación) se borra el usuario con `CancellationToken.None` y mejor esfuerzo, y se registra un aviso solo con ID y tipo. Con 503 sin respuesta o 5xx (el usuario pudo crearse) se busca por `cotorra_user_id` y se borra. El aviso `MemberJoined` va tras el commit y un fallo suyo no deshace el alta.
- **Cliente de la Admin API:** `CreateUserWithPasswordAsync` (`emailVerified=true`, atributos y credencial de contraseña no temporal). Keycloak da el 400 de política como `{"error":"invalidPasswordMinLengthMessage",…}` sin `field` (comprobado con un Keycloak real): `ReadValidationErrorAsync` lo traduce a `Field="password"` solo si el identificador empieza por `invalidPassword`; el resto del cuerpo se sigue descartando. Se quita `SetRegistrationAllowedAsync`.
- **`start` (T-66):** `intent=register` ya no añade `prompt=create` (se acepta y se trata como `login`); acepta `login_hint` (≤ 256 caracteres, sin caracteres de control) y lo pasa a Keycloak. El correo viaja en la URL de `start` (no la registran ni el gateway ni Caddy: sin logs de acceso con consulta).
- **Carga bajo el bloqueo:** la llamada a Keycloak se hace con la transacción y el bloqueo consultivo del registro abiertos (necesario para que la invitación y el correo se resuelvan juntos), así que los registros se serializan durante `IdpAdmin:RequestTimeoutSeconds` como máximo. Es aceptable para una comunidad privada; con mucho tráfico habría que reservar la invitación en dos pasos.
- **Pruebas (T-67):** `OidcRegisterTests` (59 casos, con `FakeIdpAdmin`; incluye la tabla compartida de contraseñas, 403 idéntico con correo existente y nuevo y sin llamar a Keycloak aunque esté caído, 409 local y de Keycloak sin gastar la invitación, compensación con la respuesta perdida y con fallo de la base, cinco registros simultáneos con una invitación de un uso, el primer usuario, el límite 429, 404 en `local` y `dual` y logs sin correo ni contraseña); `KeycloakRealTests` con un Keycloak real (registro cerrado, creación con contraseña con entrada y alta de TOTP con `login_hint`, errores 409/400 sin filtrar datos, vectores de la política al crear, y el endpoint completo con compensación real); `OidcTests` (sin `prompt` y `login_hint`), `EndpointMapTests` (59 filas).
- **Web (T-68):** `RegisterForm` sirve a todos los modos (`oidc` llama a `authApi.oidcRegister` y sigue a `start?returnTo=…&login_hint=…`); `OidcRegisterForm` desaparece. `/invite/:code` en `oidc` ofrece «Crear cuenta» (formulario con el código relleno) y «Ya tengo cuenta». Errores por campo y 403/409/503 como alerta. e2e: `keycloak.ts` (`registrarConKeycloak`, `enviarRegistroDeLaApp`, `primeraEntradaEnKeycloak`), `keycloak.spec.ts` (invitación, sin invitación, código inexistente, correo repetido, formulario de la app y que Keycloak no ofrece su registro), `mfa.spec.ts`, `flujos.spec.ts` y `sesion.spec.ts` (el de «sin invitación» ya corre también en `oidc`). En `mfa.spec.ts` se añade `dejarPasarUnSegundo` antes de «Confirmar identidad» (carrera de `max_age=0` que ya describe la nota del incremento 5; con el alta más rápida salía a la luz).
- **Limpieza (T-69):** `idp-migrate --registration` sale del comando, de la ayuda y de sus pruebas (hay una que comprueba que ya no existe); no lo citaba ninguna guía.
- **Verificado:** `dotnet build` sin avisos y `dotnet test api/SomosCotorra.slnx` 1140 pasadas y 0 fallidas (Api y Gateway). Web: `npm run lint`, `npm run build` y `npm test` en verde (515 pruebas; antes 502). e2e contra un stack aislado (proyecto compose propio, puertos y secretos propios, Vite en otro puerto): `oidc` en dos tandas: `keycloak`, `sesion`, `flujos` e `invitaciones` 22 pasadas y 1 saltada (la de la contraseña propia), y `mfa`, `perfil`, `acceso`, `miembros`, `moderacion`, `canales` y `chat` 40 pasadas y 3 saltadas (contraseña propia, `mfa-reset` sin `E2E_IDP_ADMIN_COMMAND`); en la primera pasada fallaron una prueba mía (la ruta `/registrations` se calculaba mal) y dos de `mfa` (el alta inline sin actualizar y la carrera de `max_age=0`), corregidas y repetidas en verde; `local` 22 pasadas y 12 saltadas (`sesion`, `acceso`, `flujos`, `invitaciones`, `keycloak`, `mfa`). El stack aislado se eliminó con sus volúmenes e imágenes. `scan-leaks` limpio.
- **Sin verificar:** `dual` en e2e (el registro de `dual` es el local y no cambia; lo cubren `AuthModeTests` y `OidcRegisterTests`); `voz`, `pantalla`, `e2ee` y `capturas` en `oidc`; el escritorio (a mano); cerrar un realm ya importado desde la consola (documentado, no ejecutado).

Correcciones tras la revisión de T-70 (CAMBIOS REQUERIDOS):

- **Cancelación durante el alta (bloqueante):** `OidcRegisterEndpoint` atrapa cualquier excepción que no sea `IdpAdminException` en la llamada de creación (incluida `OperationCanceledException`), busca el usuario por `cotorra_user_id` y lo borra con `CancellationToken.None` antes de propagar. Con ello no se puede llegar a un usuario de Keycloak sin perfil local por cancelación antes, durante o después de la creación. Pruebas en `OidcRegisterTests` (cancelación antes, durante, después del commit pendiente y un cliente que aborta la petición a mitad); `FakeIdpAdmin` ahora borra también sus índices al eliminar, como Keycloak.
- **Pruebas unitarias del cliente:** `KeycloakAdminClientTests` cubre `CreateUserWithPasswordAsync` (cuerpo, la contraseña solo en la credencial, 400 de política a `password`, 400 de correo a `email`, 409 y 5xx, sin contraseña ni correo en las excepciones).
- **Anotado, sin cambiar:** si se pierde la respuesta de un alta ya hecha (el cliente no ve el 201), el reintento recibe el 409 genérico o el 403 por invitación gastada. Resolverlo exigiría reconocer al mismo solicitante y complicaría el diseño.

## 6. Producción y documentación

- [x] **T-39** Compose de producción y variables.
  - Requisitos: RF-02, RNF-05.
  - Archivos: `infra/docker-compose.prod.yml` (`keycloak-db-init`; `keycloak` con `mem_limit`, heap, `x-logging`, healthcheck, `127.0.0.1:8090`, `KC_PROXY_TRUSTED_ADDRESSES` y `KC_LOG_LEVEL`; variables de la API y del gateway), `infra/env.prod.example`.
  - Dependencias: T-38, T-70.
  - Hecho cuando: `docker compose -f infra/docker-compose.prod.yml config` es válido sin secretos literales; la API tiene `Oidc__DeleteOrphans: "true"` fijo (decisión 20; el código mantiene `false` por defecto para local); la subred e IP fijas no cambian; `keycloak` tiene el mismo `KC_LOG_LEVEL` que en local (T-05, RNF-03), de modo que los `WARN` de `UserResource` y `UsersResource` no registran correos.
- [x] **T-40** Caddy: `/idp`, bloqueos y CSP separada.
  - Requisitos: RF-02, RNF-02.
  - Archivos: `infra/Caddyfile`.
  - Dependencias: T-39.
  - Hecho cuando: se cumplen los CA de RNF-02 (una sola CSP en `/idp`; la de la app sin cambios fuera; admin, master y la consola de cuenta inaccesibles) comprobados con la imagen de Caddy y la PdC P3; `/idp` va antes de la SPA.
- [x] **T-41** Copias y restauración con la base de Keycloak.
  - Requisitos: RF-19.
  - Archivos: `infra/backup.sh`, `infra/restore.sh`, `infra/backup-common.sh` (si procede).
  - Dependencias: T-39.
  - Hecho cuando: se cumplen los CA de RF-19 (dos volcados válidos, restauración con Keycloak parado durante el intercambio, compatibilidad con copias antiguas); `infra/deploy.sh` no cambia.
- [x] **T-42** Guía de producción.
  - Requisitos: RF-20, RNF-02, RNF-05.
  - Archivos: `infra/PRODUCCION.md` (secciones «Keycloak» y «Transición a Keycloak y vuelta atrás»; actualizar «Copias de seguridad y restauración» y «Content-Security-Policy y Permissions-Policy»).
  - Dependencias: T-30, T-39 a T-41.
  - Hecho cuando: la guía cubre los pasos de RF-20, la administración **solo** por túnel SSH (comando del túnel, `127.0.0.1:8090` sin publicar, 404 en `/idp/admin` y `/idp/realms/master` desde fuera; decisión 18), cómo cerrar el registro de un realm ya importado (T-65), el consumo medido, la alternativa con subdominio y el primer despliegue (incluido el caso de que la construcción no quepa en `--wait-timeout 600`); no tiene secretos ni datos reales.
- [x] **T-63** MFA en producción y en la guía.
  - Requisitos: RF-20, RF-23, RF-27, RNF-02, RNF-13.
  - Archivos: `infra/docker-compose.prod.yml` y `infra/env.prod.example` (RP ID desde `APP_DOMAIN`), `infra/Caddyfile` (`img-src 'self' data:` solo en `/idp`), `infra/PRODUCCION.md`.
  - Dependencias: T-39, T-40, T-42, T-60.
  - Hecho cuando: la guía cubre NTP, la MFA del realm `master` y la sustitución del administrador inicial (D-40), `mfa-reset` con verificación de identidad fuera de banda, el aviso previo a los usuarios (cierre de sesiones y alta de TOTP el día del cambio), la fase `dual` de 24 h como máximo, `revoke-all-sessions` en el corte, la ventana de reversión de 7 días (D-14, confirmada por la decisión 18), la advertencia del RP ID, el borrado automático de huérfanos de Keycloak tras 24 h (`Oidc__DeleteOrphans=true`, decisión 20, con la comprobación de `idp-migrate --verify` antes de que pasen las 24 h del corte) y que un titular de invitación puede registrarse con un correo que no es suyo (riesgo aceptado, decisión 20); la CSP de la app no cambia.
- [x] **T-71** Guía de la prueba manual del escritorio (decisión 18).
  - Requisitos: RF-30, RF-28.
  - Archivos: `desktop/README.md` («Lista de comprobación manual»: puntos nuevos de Keycloak, MFA y passkeys).
  - Dependencias: T-68 (registro cerrado en local) y la respuesta a P-05.
  - Hecho cuando: el README tiene los pasos de RF-30, el aviso de que un portable de verdad exige HTTPS (`origin.rs:78-84`) y la opción elegida en P-05; el usuario sabe dónde anotar el resultado (T-55). Ningún agente ejecuta la app.
- [x] **T-72** Herramienta `idp-admin local-password-reset <id>` (decisión 21: no volver atrás + herramienta).
  - Requisitos: RF-20, RF-27, RNF-05.
  - Archivos: `api/src/SomosCotorra.Api/Auth/Idp/IdpAdminCommand.cs` y `IdpCommandHost.cs` (Identity en el host de comandos), `Auth/IdentitySetup.cs` (opciones de Identity compartidas con `Program.cs`), `api/tests/.../IdpLocalPasswordResetTests.cs`, `infra/PRODUCCION.md`, `docs/referencia.md`.
  - Dependencias: T-60, T-64.
  - Hecho cuando: la contraseña se lee de la entrada estándar (nunca por argumento), cumple la política de Identity y 128; aplica el hash local, quita el bloqueo, revoca refresh, rota el stamp y no quita `IdpDisabledAt`; la guía explica el procedimiento y la regla de no volver atrás. Nota: con `IdpDisabledAt` sale con 0 y un aviso fijo.
- [x] **T-43** Ensayo de transición y reversión en local.
  - Requisitos: RF-20, RNF-05, RNF-06, RNF-10.
  - Archivos: ninguno (ensayo); el resultado se anota en este `tasks.md`.
  - Dependencias: T-37, T-42.
  - Hecho cuando:
    - con usuarios ficticios sembrados en modo `local`, todos entran tras el corte con su contraseña anterior;
    - **ninguna sesión previa sigue viva** tras `revoke-all-sessions` y el reinicio (T-64), y todos vuelven a entrar con contraseña y alta de TOTP;
    - la fase `dual` cabe holgadamente en el máximo de 24 h propuesto (se anota cuánto dura);
    - la parte del escritorio no la hacen los agentes: es la prueba manual del usuario (T-71 y T-55), que tiene que estar anotada antes del corte;
    - la reversión a `local` funciona sin restaurar copias;
    - Keycloak queda por debajo de 1 GB.
- [x] **T-44** Documentación general.
  - Requisitos: RNF-07, RNF-08.
  - Archivos: `README.md` (modos, flujo, endpoints, `rat`), `AGENTS.md` (línea de estado, comandos del tema, Java y Maven), `plan-arquitectura-y-fases.md` (línea 37 y sprint), `desktop/README.md` (inicio de sesión en `/idp` dentro de la ventana).
  - Dependencias: T-42.
  - Hecho cuando: los textos coinciden con la implementación y no contienen credenciales ni datos reales.
- [x] **T-45** Verificación global y revisión final del supervisor.
  - Resultado: `CAMBIOS REQUERIDOS` solo por la consulta SQL de `infra/PRODUCCION.md` (`"Users"` en lugar de `"AspNetUsers"`), ya corregida junto con cuatro notas menores de la guía. El resto quedó aprobado.
  - Verificado: publicar no cambia producción (con un stack aislado), 1147 pruebas de la API y 515 de la web.
  - Requisitos: todos los de los incrementos 1 a 6.
  - Archivos: ninguno. Propuesta de mensajes de commit en Conventional Commits, sin atribución a IA.
  - Dependencias: T-43, T-44.
  - Hecho cuando: pasan `dotnet build` y `dotnet test api/SomosCotorra.slnx`, `npm run build`, `npm run lint`, `npm test`, `npm run build:idp-theme`, `npm run test:e2e` (en `oidc`), `docker build -f infra/keycloak.Dockerfile .` y `node .githooks/scan-leaks.mjs --all`; hay informe del supervisor. Dos rechazos seguidos implican consultar al usuario. El corte en producción lo hace el usuario con la guía.

Notas de la implementación del incremento 6 (pendiente la revisión de T-45; el corte en producción lo hace el usuario con la guía):

- **Prueba débil del 5B corregida.** `FakeIdpAdmin.CreateDelayAfterMs` retrasa DESPUÉS de crear el usuario (con el token de la petición). `Un_cliente_que_cancela_la_peticion_a_mitad_no_deja_usuario_en_keycloak` lo usa y además exige `CreateUserWithPassword` = 1 y `DeleteUser` = 1. Mutación en una copia del árbol (sin el `catch (Exception)` de `OidcRegisterEndpoint.cs`): esa prueba y `Una_cancelacion_mientras_keycloak_crea_el_usuario_lo_borra_por_el_atributo` fallan (`Idp.Count("DeleteUser")` esperado 1, encontrado 0); con el arreglo, las cuatro pruebas de cancelación pasan. La copia se borró.
- **Publicar no cambia producción (RESTRICCIÓN CRÍTICA).** `keycloak-db-init` y `keycloak` van en el perfil `idp`, que solo se activa con `COMPOSE_PROFILES=idp` en `infra/.env` (también lo lee `deploy.sh`, que usa `--env-file infra/.env`, y `backup.sh`). Sin él: `docker compose config --services` da exactamente los mismos siete servicios que antes y la diferencia de `config` frente a `HEAD` son solo variables nuevas en `api` (`Auth__Mode=local`, `Oidc__*`, `IdpAdmin__*`, secretos vacíos) y en `gateway` (destino del cluster `keycloak`); no hay avisos de variables sin definir. Las variables nuevas se escriben `${VAR-}` y no `${VAR:-}`: así un `.env` anterior a Keycloak no provoca avisos y el escáner de credenciales las acepta (`:-valor` lo marca). La API en `local` no lee `Oidc__*` ni `IdpAdmin__*` (opciones validadas solo si el modo no es `local`) y la reconciliación no hace nada en `local`, aunque `Oidc__DeleteOrphans` sea `true`. Comprobado en el ensayo con un `.env` sin variables de Keycloak: `up -d --build --wait --wait-timeout 600` (lo que ejecuta `deploy.sh`) terminó con 0 en 71 s, `{"mode":"local"}`, `/idp` 502 y la CSP de la app intacta. `deploy.sh` no cambia; su copia previa es el `backup.sh` del clon antes del `checkout` (el anterior, sin Keycloak), y el `backup.sh` nuevo en un stack sin la base `keycloak` solo avisa y no falla.
- **T-39.** `docker-compose.prod.yml`: servicios con `mem_limit: 1g`, heap 768 MB, `x-logging`, healthcheck, `127.0.0.1:8090:8080`, `KC_PROXY_TRUSTED_ADDRESSES=172.29.240.3`, `KC_LOG_LEVEL` igual que en local, RP ID y origen del realm desde `APP_DOMAIN`, `Oidc__DeleteOrphans: "true"`. Sin IP fija nueva (no hace falta). `env.prod.example` con valores vacíos y `COMPOSE_PROFILES`/`AUTH_MODE` comentados. Con el perfil activo, `up --wait` termina bien aunque `keycloak-db-init` salga con 0.
- **T-40.** `Caddyfile`: la CSP de la app pasa a `@app not path /idp /idp/*`; `/idp` va antes de la SPA con su CSP y `header_down -Content-Security-Policy`; 404 para `/idp/admin*`, `/idp/realms/master*`, `/idp/realms/cotorra/account*` y `/idp/realms/cotorra/clients-registrations*`. Con la imagen de Caddy del ensayo: una sola cabecera CSP en una página de Keycloak (la de `/idp`, con `img-src data:`), la de la app fuera, y 404 en `/idp/admin`, `/idp/admin/`, `/idp/admin/master/console/`, `/idp/realms/master`, `.well-known` de master, la consola de cuenta, `/idp/ADMIN/`, `/idp//admin/`, `/idp/%61dmin/`, `/idp/Realms/Master`, `clients-registrations`, `/idp/health/ready`, `/idp/metrics` y `/idp/foo`; `/idpx` cae en la SPA.
- **T-41.** `backup.sh` vuelca `keycloak.dump` si existe la base (con `pg_restore --list`); `restore.sh` restaura con `keycloak_restore` (propietario `keycloak`, `--role`), intercambio en la misma transacción que la de la app, con Keycloak parado si estaba en marcha, y lo vuelve a arrancar; una copia sin `keycloak.dump` avisa y no toca la base. `backup-common.sh` añade `--profile idp` a `COMPOSE` y `keycloak_db_exists`. No había pruebas automáticas de los scripts: se probaron en el ensayo (abajo).
- **T-42, T-63.** `infra/PRODUCCION.md`: secciones «Keycloak» y «Transición a Keycloak y vuelta atrás», y actualizadas las de copias, CSP, comprobaciones, firewall, configuración y despliegue automático.
- **T-71.** `desktop/README.md`, «Prueba manual de Keycloak (antes del corte)»: aviso del HTTPS, `npm run dev` contra el stack local en `oidc`, los siete pasos de RF-30, qué decide el resultado y dónde anotarlo (T-55). El botón «Añadir passkey» está oculto en el escritorio (`SecuritySection.tsx`), así que el paso 4 es comprobarlo y crear la passkey en el navegador; el 5, ver si sirve en el escritorio.
- **T-44.** `README.md`, `AGENTS.md`, `plan-arquitectura-y-fases.md`, `docs/referencia.md` («Inicio de sesión con Keycloak») y `desktop/README.md`.
- **T-43, ensayo en un stack aislado** (proyecto compose `cotorra-ensayo`, `docker-compose.prod.yml` con un override de puertos solo en loopback, dominios `*.localhost` con el TLS interno de Caddy, secretos aleatorios en el scratchpad, 7 usuarios ficticios sembrados en `local`; stack y volúmenes eliminados al terminar):
  1. Despliegue sin variables de Keycloak: 71 s, sano, `local`.
  2. Siembra: 7 usuarios por la API en `local`, 7 de 7 entran.
  3. Copia previa: sin `keycloak.dump` (aviso).
  4. Activar Keycloak (secretos + `COMPOSE_PROFILES=idp`): `up --wait` 43 s con caché; `keycloak-db-init` Exited (0); realm importado con `registrationAllowed=false`.
  5. Cerrar el registro de un realm ya importado: se abrió con kcadm y se cerró desde la consola real (Playwright, por el puerto de «túnel»): de activo a inactivo. Hallazgo: sin `attributes.frontendUrl` en el realm `master` la consola se queda cargando; está en la guía.
  6. `dual`: `AUTH_MODE=dual` y `idp-migrate --dry-run` (7 por crear, salida 0), migración (Creados 7, salida 0), `--verify` (Huecos 0, salida 0, 7 sin segundo factor). Un usuario migrado entró por Keycloak con su contraseña original y se le obligó a dar de alta TOTP y códigos. Los siete siguieron entrando por la vía local.
  7. Corte: copia con `keycloak.dump`; `--sync` (Sincronizados 7) y `--verify` 0; `AUTH_MODE=oidc`; `revoke-all-sessions` sin `--yes` salió con 64, con `--yes` con 0 (7 usuarios, 30 refresh revocados) y repetido con 0 (0 revocados); `up -d --wait api`. Tras el reinicio: 0 familias de refresh activas; dos JWT y refresh previos: `/api/me` 401, refresh 401, negociación del hub 401; un navegador con SignalR conectado acabó en `/login` con el WebSocket cerrado.
  8. `oidc`: los siete usuarios migrados entraron con su contraseña original y dieron de alta TOTP (el primero ya lo había hecho en `dual`; de los otros seis, cinco a la primera y uno tras un 429 de mi propio bucle desde una sola IP); `mfa-reset` de uno: salida 0, y volvió a pedir el alta; con un ID inexistente, salida 1.
  9. Registro tras el corte (`/api/auth/oidc/register`): 201, y entró por Keycloak con TOTP.
  10. `--report-local-gaps`: sin `--since` marca a los 8 (el `--sync` del corte renueva la fecha de la credencial); con `--since` posterior al `--sync`, solo la cuenta creada tras el corte (`sin-hash-local`, salida 1). Hallazgo: la guía exige anotar la hora tras `--sync`.
  11. Reversión: `AUTH_MODE=local` y `up -d api`, sin restaurar nada: los siete migrados entran con su contraseña original; la cuenta creada tras el corte da 401 (no hay herramienta de restablecimiento local: decisión pendiente del usuario).
  12. Restauración: copia con `keycloak.dump`, borrado de un usuario en Keycloak, `restore.sh --yes`: Keycloak volvió a tener 8 usuarios, API y Keycloak sanos y un migrado entró con TOTP; copia antigua sin `keycloak.dump`: aviso, aplicación restaurada y Keycloak intacto (8 usuarios).
  13. RNF-05: Keycloak 560 MiB tras reiniciar y 759 MiB tras más de 20 entradas (de 1 GiB), `OOMKilled=false`, 0 reinicios; el stack completo en torno a 1 GiB. 20 entradas seguidas desde una IP dieron 3 429 de la política `auth` (20 por 60 s): artefacto del bucle, anotado en la guía.
  14. Logs: ningún servicio registró un correo.
  - **Fase `dual`:** el ensayo duró 129 s entre activar `dual` y el corte, con 7 usuarios; el máximo de 24 h es holgado (lo que lleva tiempo es probar a mano con cuentas reales).
  - **No reproducible en local (a verificar en el VPS):** TLS real de Let's Encrypt y el dominio de producción (el ensayo usó `*.localhost` con TLS interno), el túnel SSH (se usó el puerto `127.0.0.1:18090` del propio equipo), la construcción en frío de la imagen de Keycloak con el tiempo y la memoria del VPS, NTP, `deploy.sh` por SSH, y el escritorio (T-55, a mano).
  - **No ejecutado:** la secuencia de MFA y sustitución del administrador de `master` por la consola (la guía la describe con los nombres de menú de Keycloak 26), el cambio de contraseña en Keycloak seguido de `--report-local-gaps` y el alta de una passkey (cubiertas por las e2e).
- **Verificado:** `dotnet build api/SomosCotorra.slnx` sin avisos y `dotnet test api/SomosCotorra.slnx` 1147 pasadas y 0 fallidas; web: `npm run build`, `npm run lint` y `npm test` (515 pruebas) en verde; `docker compose config` del compose de desarrollo y del de producción (sin variables nuevas, con ellas y el perfil `idp`, y con `observabilidad`); imágenes de la API, el gateway, Caddy (con el cliente web) y Keycloak (la misma que `ci.yml` construye) construidas por compose en el ensayo; `node .githooks/scan-leaks.mjs --all` limpio. Las e2e no se han vuelto a ejecutar (no cambia ni la web ni la API).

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
| RF-03 Realm `cotorra` | T-06, T-56, T-65 |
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
| RF-17 Web: entrada, registro e invitación | T-33, T-35, T-37, T-68 |
| RF-18 Web: configuración de usuario | T-34, T-35, T-37 |
| RF-19 Copias y restauración | T-41 |
| RF-20 Transición y reversión | T-30, T-42, T-43, T-63, T-64 |
| RF-21 Retirada del modo local | T-46, T-47, T-48 |
| RF-22 Rediseño de las pantallas de acceso | T-49, T-50, T-51, T-52, T-53, T-09, T-33 |
| RF-23 MFA en el realm | T-54, T-56, T-62 |
| RF-24 Pantallas de MFA en el tema | T-54, T-57, T-62 |
| RF-25 La API verifica el segundo factor | T-54, T-58 |
| RF-26 Gestión de la MFA | T-59, T-61, T-62 |
| RF-27 Pérdida del dispositivo y administración | T-60, T-62, T-63, T-64 |
| RF-28 Passkeys en el escritorio | T-55, T-61, T-71 |
| RF-29 Registro cerrado | T-65, T-66, T-67, T-68, T-69, T-70 |
| RF-30 Prueba manual del escritorio | T-71, T-55 |
| RNF-01 Seguridad del flujo OIDC | T-16, T-17, T-20 |
| RNF-02 Aislamiento y CSP de `/idp` | T-02, T-07, T-40, T-42, T-54, T-57, T-63 |
| RNF-03 Privacidad y logs | T-03, T-15, T-20, T-24, T-27, T-30 |
| RNF-04 Límites y fuerza bruta | T-06, T-07, T-16, T-20 |
| RNF-05 Recursos y arranque | T-01, T-39, T-42, T-43 |
| RNF-06 Compatibilidad con clientes | T-02, T-37, T-43, T-64 |
| RNF-07 Pruebas y CI | T-11, T-19, T-20, T-31, T-36, T-44, T-62 |
| RNF-08 Dependencias y versiones | T-04, T-05, T-09, T-11, T-16, T-44 |
| RNF-09 Accesibilidad del tema | T-09 |
| RNF-10 Reversibilidad | T-14, T-30, T-43 |
| RNF-11 Rediseño compatible con la CSP | T-49, T-50, T-09, T-40 |
| RNF-12 Tamaños, movimiento y accesibilidad del rediseño | T-49, T-50, T-52, T-09 |
| RNF-13 Hora sincronizada y RP ID estable | T-56, T-63 |
