# Cambio de marca a Cotorra: tareas

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [plan.md](plan.md)

Estado: plan revisado con las respuestas del usuario (ver [intent.md](intent.md)), pendiente de aprobación. No se ha implementado nada. Antes del incremento 1, el usuario hace T-01 y T-02.

**Notación.** Marcadores (`{Viejo}`, `{viejo}`, `{VIEJO}`) y búsqueda con `rg -i "nex[o]ra"`: ver [intent.md](intent.md).

**Rutas.** Las de la API son relativas a `api/src/SomosCotorra.Api/` y las de sus pruebas, a `api/tests/SomosCotorra.Api.Tests/` (antes del incremento 1, con `{Viejo}`). Las demás, a la raíz.

**Responsables:**

- `implementador`: todo el código, la documentación, `.claude/agents/`, `.claude/skills/`, `.claude/hooks/tests/`, `.githooks/tests/`, `.claude/plans/001-005` y `design/`.
- `supervisor`: revisa cada incremento.
- Usuario: los commits, el remoto, la carpeta, los volúmenes, el exe firmado y el isotipo definitivo.

**Verificación común.** Al cerrar cada incremento, la parte de «Verificación» de [plan.md](plan.md) que le toca, comparada con la línea base de T-02.

**Commits.** Los hace el usuario, uno por incremento, en Conventional Commits y sin atribución a una IA. `design/` no se commitea. Ningún agente ejecuta `git mv`, `git add`, `commit` ni `push`.

## 0. Prerrequisitos (usuario)

- [ ] **T-01** Cerrar el plan 005 y commitear todo lo pendiente salvo `design/`.
  - Requisitos: RNF-01, RNF-06.
  - Archivos: lo pendiente según `git status` (gateway, sonidos, `web/public/images/cotorra.png`, agentes, hooks, `.claude/skills/`, `.claude/plans/005-…` y `006-…`).
  - Dependencias: ninguna.
  - Hecho cuando: el incremento 2 del plan 005 está revisado y commiteado, y `git status` solo muestra `design/` sin seguimiento.
- [ ] **T-02** Línea base y pila parada.
  - Requisitos: RNF-01.
  - Archivos: ninguno.
  - Dependencias: T-01.
  - Hecho cuando: están anotados los números de pruebas de `dotnet test`, `npm test` (web), `cargo test` y los tres `node --test`, y la pila local está parada sin `-v`.

## 1. Estructura .NET

- [ ] **T-03** Mover la solución, los proyectos, el contexto y el snapshot.
  - Requisitos: RF-04, RNF-06.
  - Archivos:
    - `api/{Viejo}.slnx`;
    - `api/src/{Viejo}.Api/`, `api/src/{Viejo}.Gateway/`, `api/tests/{Viejo}.Api.Tests/` y `api/tests/{Viejo}.Gateway.Tests/`, con sus `.csproj`;
    - `Data/{Viejo}DbContext.cs` y `Data/Migrations/{Viejo}DbContextModelSnapshot.cs`.
  - Dependencias: T-02.
  - Hecho cuando: se ha movido con `Move-Item` tras borrar `bin/` y `obj/`, y `rg --files api | rg -i "nex[o]ra"` no devuelve nada.
- [ ] **T-04** Sustituir los espacios de nombres, el contexto y las migraciones.
  - Requisitos: RF-04, RNF-01, RNF-03.
  - Archivos: los `.cs`, `.csproj` y `.slnx` de `api/`, incluidas las 7 migraciones, sus `Designer` y el snapshot, `Account/AccountEndpoints.cs:156` y `Account/AvatarEndpoints.cs:58`.
  - Dependencias: T-03.
  - Hecho cuando: `rg "Nex[o]ra" api` no devuelve nada, ningún `[Migration("…")]` ha cambiado, y la BOM y los finales de línea se conservan.
- [ ] **T-05** Rutas fuera de `api/`.
  - Requisitos: RF-04, RF-11.
  - Archivos: `api/Dockerfile:4-7,15`, `.github/workflows/ci.yml:36,39`, `README.md:113,139,145,148`, `AGENTS.md:100`, `.claude/skills/pruebas-api/SKILL.md:14-18`.
  - Dependencias: T-04.
  - Hecho cuando: los comandos documentados apuntan a `api/SomosCotorra.slnx` o a `api/src/SomosCotorra.Api`, y el `ENTRYPOINT` es `SomosCotorra.Api.dll`.
- [ ] **T-06** Verificar el incremento 1.
  - Requisitos: RF-04, RNF-01.
  - Archivos: ninguno.
  - Dependencias: T-05.
  - Hecho cuando:
    - el build no da avisos;
    - `dotnet test` pasa con la línea base y sin `PendingModelChangesWarning`;
    - `docker build -f api/Dockerfile api` construye la imagen;
    - opcional: `has-pending-model-changes` limpio.
- [ ] **T-07** Revisión del `supervisor` del incremento 1.
  - Requisitos: RF-04, RNF-01, RNF-03, RNF-07.
  - Archivos: el diff del incremento.
  - Dependencias: T-06.
  - Hecho cuando: `APROBADO` y el usuario ha commiteado (mensaje en [plan.md](plan.md)).

## 2. Identificadores de ejecución de la API

- [ ] **T-08** Renombrar la cookie, el emisor y la audiencia, el prefijo de Redis y el de las bases de prueba.
  - Requisitos: RF-05.
  - Archivos:
    - `Auth/AuthEndpoints.cs:21`, `Common/Options.cs:9-10,101`, `appsettings.json:11-12`;
    - `AccountTests.cs:35`, `AuthTests.cs:226`, `HubResilienceTests.cs:114`, `Support/ApiFactory.cs:173,192`, `Support/SharedPostgres.cs:23`;
    - `api/tests/SomosCotorra.Gateway.Tests/RoutingTests.cs:45` y `Support/FakeBackend.cs:68`.
  - Dependencias: T-07.
  - Hecho cuando: `rg -i "nex[o]ra" api` no devuelve nada y las pruebas de la API usan `AuthEndpoints.CookieName` donde está a su alcance.
- [ ] **T-09** `BrandIdentifiersTests`.
  - Requisitos: RNF-05, RF-05.
  - Archivos: `BrandIdentifiersTests.cs` (nuevo).
  - Dependencias: T-08.
  - Hecho cuando: cubre los seis puntos de RNF-05 con nombres genéricos en las pruebas negativas (sin el nombre anterior) y `dotnet test` pasa.
- [ ] **T-10** Revisión del `supervisor` del incremento 2.
  - Requisitos: RF-05, RNF-05, RNF-07.
  - Archivos: el diff del incremento.
  - Dependencias: T-09.
  - Hecho cuando: `APROBADO` y el usuario ha commiteado.

## 3. Infraestructura

- [ ] **T-11** Compose, LiveKit, Caddy, ejemplos de variables y `COTORRA_DESKTOP_DIR` en todas partes.
  - Requisitos: RF-06.
  - Archivos:
    - `infra/docker-compose.yml:1,15,26,46-47,54,101-107`;
    - `infra/docker-compose.prod.yml:10,47,69,84,111-112,117,162-170`;
    - `infra/livekit.yaml:13`, `infra/livekit.prod.yaml:2,13,22`;
    - `infra/Caddyfile:98-101`, `infra/.env.example:6`, `infra/env.prod.example:16,32,40`;
    - `desktop/README.md` y `desktop/scripts/release-manifest.mjs:9,110` (solo la variable del directorio);
    - `AGENTS.md:5` (solo la variable).
  - Dependencias: T-10.
  - Hecho cuando: no queda ninguna variable `{VIEJO}_` de infraestructura, los nombres del `sed` coinciden entre el compose y los YAML, y Caddy habla de ejecutables portables.
- [ ] **T-12** Scripts de copia.
  - Requisitos: RF-06.
  - Archivos: `infra/backup-common.sh:6-11,22-23,58,61,77`.
  - Dependencias: T-11.
  - Hecho cuando: los scripts usan `COTORRA_COMPOSE_FILES`, `COTORRA_ENV_FILE` y `COTORRA_PROJECT` con los valores por defecto `somoscotorra-prod`, `/var/backups/somoscotorra` y `somoscotorra-attachments`, y `bash -n` pasa con LF.
- [ ] **T-13** `infra/PRODUCCION.md` y la guía «Cambio de nombre a Cotorra».
  - Requisitos: RF-06, RF-12, RNF-04.
  - Archivos: `infra/PRODUCCION.md`.
  - Dependencias: T-12.
  - Hecho cuando:
    - la guía tiene los ocho pasos de [plan.md](plan.md) (incremento 3), con marcadores y sin el nombre anterior;
    - incluye el aviso de borrado irreversible, los efectos y la variante local;
    - la publicación ya habla del portable;
    - `rg -i "nex[o]ra" infra` no devuelve nada.
- [ ] **T-14** Verificar el incremento 3.
  - Requisitos: RF-06.
  - Archivos: un archivo de variables ficticio en el scratchpad.
  - Dependencias: T-13.
  - Hecho cuando:
    - `config -q` pasa en desarrollo y en producción;
    - la pila local se levanta, `/health` da 200, LiveKit está sano y hay volúmenes `somoscotorra_*`;
    - la imagen de Caddy se construye;
    - no se ha borrado ningún volumen.
- [ ] **T-15** Revisión del `supervisor` del incremento 3.
  - Requisitos: RF-06, RF-12, RNF-04, RNF-07.
  - Archivos: el diff del incremento.
  - Dependencias: T-14.
  - Hecho cuando: `APROBADO` y el usuario ha commiteado.

## 4. Identidad gráfica

- [ ] **T-16** Isotipo provisional.
  - Requisitos: RF-02.
  - Archivos: `desktop/src-tauri/icons/source.png` (sustituido), a partir de `web/public/images/cotorra.png`.
  - Dependencias: T-15.
  - Hecho cuando: el script del scratchpad (PowerShell y `System.Drawing`) ha generado un PNG de 1024×1024 con el pájaro entero y sin la palabra, comprobado a ojo con Read.
- [ ] **T-17** Iconos de escritorio.
  - Requisitos: RF-02.
  - Archivos: `desktop/src-tauri/icons/{32x32.png,128x128.png,128x128@2x.png,icon.png,icon.icns,icon.ico}`.
  - Dependencias: T-16.
  - Hecho cuando: se han generado con `npx tauri icon … -o <scratchpad>` y se han copiado solo esos seis, sin archivos nuevos en `icons/`.
- [ ] **T-18** Recursos web.
  - Requisitos: RF-02.
  - Archivos: `web/public/favicon.ico` y `web/public/images/cotorra-isotipo-128.png` (nuevos).
  - Dependencias: T-17.
  - Hecho cuando: son copias de `icon.ico` y `128x128.png`, y `cotorra.png` no ha cambiado.
- [ ] **T-19** Verificar y revisar el incremento 4.
  - Requisitos: RF-02, RNF-07.
  - Archivos: el diff del incremento.
  - Dependencias: T-18.
  - Hecho cuando: `cargo test --locked` y `npm run build` (web) pasan, `supervisor` da `APROBADO` y el usuario ha commiteado.

## 5. Web

- [ ] **T-20** Textos visibles y logotipo.
  - Requisitos: RF-01, RF-02.
  - Archivos: `web/index.html:7` (y el `<link rel="icon">`), `web/src/pages/AuthPages.tsx:15`, `web/src/pages/AppLayout.tsx:113-114`, `web/src/styles.css:184-190`, `web/src/chat/UnreadContext.tsx:107`, `web/src/desktop/notify.ts:27-28`, `web/src/desktop/DesktopSection.tsx:87`, `web/src/desktop/UpdateNotice.tsx:45`.
  - Dependencias: T-19.
  - Hecho cuando: se cumplen los criterios de RF-01 y RF-02 de la web, y el isotipo del rail y de la página de acceso es decorativo (`alt=""`).
- [ ] **T-21** Identificadores técnicos de la web.
  - Requisitos: RF-07.
  - Archivos: `web/package.json:2`, `web/package-lock.json:2,8` (a mano), `web/src/voice/devices.ts:4-5`, `web/src/pages/membersOpen.ts:6`, `web/src/api/session.ts:12`, `web/src/voice/e2ee.ts:33`, `README.md:207`.
  - Dependencias: T-20.
  - Hecho cuando: los valores coinciden con la tabla de sustitución y `npm ci` pasa sin modificar el archivo de bloqueo.
- [ ] **T-22** Pruebas unitarias y e2e.
  - Requisitos: RF-01, RF-02, RF-07, RNF-01.
  - Archivos: `web/src/chat/unread.test.ts:45-47`, `web/src/api/session.test.ts:105`, `web/src/pages/UserSettingsPage.test.tsx:201`, `web/src/desktop/index.test.ts:62-63`, `web/src/desktop/notify.test.ts:9`, `web/src/voice/e2ee.test.ts`, `web/e2e/chat.spec.ts:183`, `web/e2e/voz.spec.ts:252`.
  - Dependencias: T-21.
  - Hecho cuando: las pruebas usan los valores nuevos, hay aserción del prefijo de la sal y el número de pruebas es igual o mayor que la línea base.
- [ ] **T-23** Verificar el incremento 5.
  - Requisitos: RF-01, RF-02, RF-07.
  - Archivos: ninguno.
  - Dependencias: T-22.
  - Hecho cuando: `npm run build`, `npm run lint` y `npm test` pasan, la e2e completa pasa con la pila de T-14, y `rg -i "nex[o]ra" web` no devuelve nada.
- [ ] **T-24** Revisión del `supervisor` del incremento 5.
  - Requisitos: RF-01, RF-02, RF-07, RNF-07.
  - Archivos: el diff del incremento.
  - Dependencias: T-23.
  - Hecho cuando: `APROBADO` y el usuario ha commiteado.

## 6. Escritorio: marca

- [ ] **T-25** Configuración, manifiestos y archivos de bloqueo.
  - Requisitos: RF-08, RNF-03.
  - Archivos: `desktop/src-tauri/tauri.conf.json:3,5`, `desktop/src-tauri/Cargo.toml:2,4,10`, `desktop/src-tauri/src/main.rs:5`, `desktop/src-tauri/Cargo.lock:2361`, `desktop/package.json:2,5`, `desktop/package-lock.json:2,8`.
  - Dependencias: T-19.
  - Hecho cuando:
    - se ha hecho `cargo clean` antes y `cargo check` (sin `--locked`) después;
    - en `Cargo.lock` solo cambia la entrada raíz;
    - no se han ejecutado `cargo update` ni `npm install`;
    - `npm ci` pasa.
- [ ] **T-26** Variables de compilación `COTORRA_*`.
  - Requisitos: RF-08, RNF-04.
  - Archivos: `desktop/src-tauri/build.rs:1,24-56`, `desktop/src-tauri/src/origin.rs`, `desktop/src-tauri/src/updater.rs:7-9,25,27,292-301`, `desktop/src-tauri/src/lib.rs:33`, `desktop/scripts/{build,minisign,release-manifest}.mjs`, `.github/workflows/ci.yml:73`, `AGENTS.md:102`, `README.md:219,226`.
  - Dependencias: T-25.
  - Hecho cuando: no queda ninguna variable `{VIEJO}_` en `desktop`, `.github`, `AGENTS.md` ni `README.md`, y la prueba de firma real usa `COTORRA_TEST_EXE`, `COTORRA_TEST_SIG` y `COTORRA_TEST_VERSION`.
- [ ] **T-27** Textos visibles y datos de prueba.
  - Requisitos: RF-03.
  - Archivos: `desktop/src-tauri/src/lib.rs:1,72,125,198,208-212`, `desktop/src-tauri/src/tray.rs:25,38`, `desktop/src-tauri/src/settings.rs:62`, `desktop/src-tauri/src/updater.rs:218,272`, `desktop/ui/index.html:1`, `desktop/src-tauri/build.rs:74`.
  - Dependencias: T-26.
  - Hecho cuando: se cumplen los criterios de RF-03 sin contar `desktop/README.md` (incremento 7).
- [ ] **T-28** Verificar el incremento 6.
  - Requisitos: RF-03, RF-08.
  - Archivos: ninguno.
  - Dependencias: T-27.
  - Hecho cuando: `cargo fmt --check`, `cargo clippy --all-targets --locked -- -D warnings`, `cargo test --locked` y `node --test scripts/*.test.mjs` pasan.
- [ ] **T-29** Revisión del `supervisor` del incremento 6.
  - Requisitos: RF-03, RF-08, RNF-03, RNF-07.
  - Archivos: el diff del incremento.
  - Dependencias: T-28.
  - Hecho cuando: `APROBADO` y el usuario ha commiteado.

## 7. Escritorio portable

- [ ] **T-30** Configuración sin NSIS.
  - Requisitos: RF-09.
  - Archivos: `desktop/src-tauri/tauri.conf.json` (bloques `bundle` y `plugins.updater`), `desktop/src-tauri/src/updater.rs:51-56`.
  - Dependencias: T-29.
  - Hecho cuando: `bundle.active` es `false`, no quedan `targets`, `createUpdaterArtifacts`, `windows.nsis` ni `installMode`, se conservan `bundle.icon` y `requireSignedVersion`, y el plugin ya no usa `installer_arg`.
- [ ] **T-31** `build.mjs` portable.
  - Requisitos: RF-09, RNF-04.
  - Archivos: `desktop/scripts/build.mjs`.
  - Dependencias: T-30.
  - Hecho cuando: el script compila con `tauri build --no-bundle`, copia a `target/release/portable/Cotorra_<versión>_x64-portable.exe`, firma con `tauri signer sign --app-version` y verifica con `checkRelease`. Sin variables, falla nombrando `COTORRA_APP_URL`.
- [ ] **T-32** Manifiesto portable.
  - Requisitos: RF-09.
  - Archivos: `desktop/scripts/release-manifest.mjs`, `desktop/scripts/release-manifest.test.mjs`.
  - Dependencias: T-31.
  - Hecho cuando: la carpeta por defecto y el nombre son los portables, la plataforma sigue siendo `windows-x86_64`, y las pruebas cubren el nombre, la carpeta, la URL y el rechazo de una versión firmada distinta.
- [ ] **T-33** Reemplazo del ejecutable y reinicio.
  - Requisitos: RF-10, RNF-04.
  - Archivos: `desktop/src-tauri/src/portable.rs` (nuevo), `desktop/src-tauri/src/updater.rs:142-153`, `desktop/src-tauri/src/lib.rs` (`setup` y declaración del módulo).
  - Dependencias: T-30.
  - Hecho cuando:
    - `replace_executable` y `cleanup_previous` tienen las cinco pruebas de RF-10;
    - `install_now` calcula la ruta antes, reemplaza, llama a `cleanup_before_exit`, lanza el exe con `SHOW_ARG` y termina;
    - si falla, restaura lo pendiente y devuelve el mensaje de [plan.md](plan.md);
    - no hay dependencias nuevas.
- [ ] **T-34** Documentación de escritorio y portable.
  - Requisitos: RF-09, RF-10, RF-11, RF-12, RNF-04.
  - Archivos: `desktop/README.md` (completo, con la lista de comprobación manual nueva), `README.md:225`, `AGENTS.md:5,98,102`, `.github/workflows/ci.yml:74`, `infra/PRODUCCION.md:294-319`, `plan-arquitectura-y-fases.md:91`.
  - Dependencias: T-32, T-33.
  - Hecho cuando: están todos los apartados de [plan.md](plan.md) (T-34), incluida la clave de siempre, ya no se habla de instalador NSIS y `rg -i "nex[o]ra" desktop` no devuelve nada.
- [ ] **T-35** Verificar y revisar el incremento 7.
  - Requisitos: RF-09, RF-10, RNF-04, RNF-07.
  - Archivos: el diff del incremento.
  - Dependencias: T-34.
  - Hecho cuando: `cargo fmt --check`, `cargo clippy --all-targets --locked -- -D warnings`, `cargo test --locked` y `node --test scripts/*.test.mjs` pasan; `supervisor` da `APROBADO`, revisando con detalle el reemplazo y el reinicio; y el usuario ha commiteado.

## 8. Documentación, agentes, hooks, planes y barrido

- [ ] **T-36** README y AGENTS.
  - Requisitos: RF-11.
  - Archivos: `README.md:1`, `AGENTS.md:1` y lo que quede de ambos.
  - Dependencias: T-35.
  - Hecho cuando: `rg -i "nex[o]ra" README.md AGENTS.md` no devuelve nada y no hay ninguna nota sobre el nombre anterior.
- [ ] **T-37** Agentes y pruebas de hooks.
  - Requisitos: RF-11, RNF-04.
  - Archivos: `.claude/agents/{explorador,implementador,planificador,supervisor}.md`, `.claude/hooks/tests/require-agents.test.mjs:126`, `.githooks/tests/hooks.test.mjs:41,91`.
  - Dependencias: T-36.
  - Hecho cuando:
    - las dos pruebas de hooks pasan;
    - `.claude/settings.json` y los tres `.mjs` de `.claude/hooks/` no aparecen en `git diff`;
    - `.githooks/tests/hooks.test.mjs` conserva LF.
- [ ] **T-38** Planes 001 a 005.
  - Requisitos: RF-11, RNF-02.
  - Archivos: todos los `.md` de `.claude/plans/001-rediseno-visual/` a `.claude/plans/005-api-gateway/`.
  - Dependencias: T-36.
  - Hecho cuando: `rg -i "nex[o]ra" .claude/plans` no devuelve nada y el diff solo contiene sustituciones de la tabla.
- [ ] **T-39** Textos de `design/`.
  - Requisitos: RF-11.
  - Archivos: `design/rediseño/Chat Simplificado.dc.html:24,26,28`.
  - Dependencias: T-36.
  - Hecho cuando: `rg -i "nex[o]ra" design` no devuelve nada, las imágenes no han cambiado y `design/` sigue sin commitear.
- [ ] **T-40** Barrido global y verificación completa.
  - Requisitos: RNF-01, RNF-02, RNF-03, RNF-04.
  - Archivos: ninguno.
  - Dependencias: T-37, T-38, T-39.
  - Hecho cuando: pasan las ocho comprobaciones de «Verificación»; `rg -n -i "nex[o]ra"` y `rg --files | rg -i "nex[o]ra"` no devuelven nada; la variante `--no-ignore` solo devuelve `infra/.env`; y `scan-leaks` pasa.
- [ ] **T-41** Revisión del `supervisor` del incremento 8.
  - Requisitos: RF-11, RNF-02, RNF-07.
  - Archivos: el diff y el resultado del barrido.
  - Dependencias: T-40.
  - Hecho cuando: `APROBADO` y el usuario ha commiteado, sin `design/`.

## 9. Pasos del usuario al final

- [ ] **T-42** Un commit por incremento.
  - Requisitos: RNF-06.
  - Archivos: ninguno.
  - Dependencias: T-07, T-10, T-15, T-19, T-24, T-29, T-35, T-41.
  - Hecho cuando: hay un commit por incremento, con los movimientos como `renamed` y sin `design/`.
- [ ] **T-43** Renombrar el remoto.
  - Requisitos: RF-13.
  - Archivos: ninguno (GitHub y `.git/config`).
  - Dependencias: T-42, con todo subido.
  - Hecho cuando: el repositorio se llama `somoscotorra`, `origin` apunta a él y `git fetch origin` funciona.
- [ ] **T-44** Renombrar la carpeta y copiar la memoria.
  - Requisitos: RF-13.
  - Archivos: la carpeta raíz y `~/.claude/projects/…`.
  - Dependencias: T-43.
  - Hecho cuando:
    - la carpeta es `d:\Desarrollo\somoscotorra` y la memoria está copiada;
    - los artefactos están limpios;
    - `core.hooksPath` vale `.githooks`;
    - las verificaciones pasan desde la carpeta nueva.
- [ ] **T-45** Docker y `.env`.
  - Requisitos: RF-12, RF-13.
  - Archivos: `infra/.env` local (y el del servidor si hay despliegue).
  - Dependencias: T-44.
  - Hecho cuando: los volúmenes de la pila anterior están borrados, `infra/.env` está revisado y, si hay despliegue, se ha seguido la guía.
- [ ] **T-46** App portable firmada y comprobación manual.
  - Requisitos: RF-09, RF-10, RF-13, RNF-04.
  - Archivos: ninguno.
  - Dependencias: T-35, T-45.
  - Hecho cuando: la app anterior está desinstalada, el exe está compilado y firmado con la misma clave, está copiado a `%LOCALAPPDATA%\Programs\Cotorra\Cotorra.exe` y la lista de `desktop/README.md` está completa, incluida la actualización 0.1.0 → 0.1.1.
- [ ] **T-47** Isotipo definitivo (no bloqueante).
  - Requisitos: RF-02.
  - Archivos: `desktop/src-tauri/icons/*`, `web/public/favicon.ico`, `web/public/images/cotorra-isotipo-128.png`.
  - Dependencias: T-19 y que el usuario entregue el isotipo limpio.
  - Hecho cuando: se han repetido T-17 y T-18 con el isotipo nuevo, `supervisor` da `APROBADO` y el usuario ha commiteado.

## Trazabilidad requisito a tareas

| Requisito | Tareas |
|---|---|
| RF-01 Nombre visible en la web | T-20, T-22, T-23, T-24 |
| RF-02 Logotipo, favicon e iconos | T-16, T-17, T-18, T-19, T-20, T-22, T-47 |
| RF-03 Nombre visible en el escritorio | T-27, T-28, T-29 |
| RF-04 Proyectos y espacios de nombres .NET | T-03, T-04, T-05, T-06, T-07 |
| RF-05 Identificadores de ejecución de la API | T-08, T-09, T-10 |
| RF-06 Infraestructura y variables | T-11, T-12, T-13, T-14, T-15 |
| RF-07 Identificadores técnicos de la web | T-21, T-22, T-23, T-24 |
| RF-08 Identificadores técnicos del escritorio | T-25, T-26, T-28, T-29 |
| RF-09 Distribución portable | T-30, T-31, T-32, T-34, T-35, T-46 |
| RF-10 Auto-update portable | T-33, T-34, T-35, T-46 |
| RF-11 Documentación, agentes, hooks y planes | T-05, T-11, T-26, T-34, T-36, T-37, T-38, T-39, T-41 |
| RF-12 Guía de migración sin el nombre anterior | T-13, T-15, T-34, T-45 |
| RF-13 Pasos del usuario al final | T-43, T-44, T-45, T-46 |
| RNF-01 Sin cambios fuera de lo pedido | T-01, T-02, T-04, T-06, T-22, T-40 |
| RNF-02 Ninguna mención del nombre anterior | T-38, T-40, T-41 |
| RNF-03 Archivos de bloqueo y codificación | T-04, T-07, T-25, T-29, T-40 |
| RNF-04 Seguridad y secretos | T-13, T-15, T-26, T-31, T-33, T-34, T-35, T-37, T-40, T-46 |
| RNF-05 Pruebas de los identificadores de ejecución | T-09, T-10 |
| RNF-06 Historial y commits | T-01, T-03, T-42 |
| RNF-07 Revisión por incremento | T-07, T-10, T-15, T-19, T-24, T-29, T-35, T-41 |
