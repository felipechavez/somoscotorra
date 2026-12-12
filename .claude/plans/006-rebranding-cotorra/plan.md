# Cambio de marca a Cotorra: plan técnico

Documentos relacionados: [intent.md](intent.md) · [specs.md](specs.md) · [tasks.md](tasks.md)

Notación (`{Viejo}`, `{viejo}`, `{VIEJO}`) y patrón de búsqueda (`rg -i "nex[o]ra"`): ver [intent.md](intent.md).

Rutas:

- Las que empiezan por `Auth/`, `Common/`, etc. son relativas a `api/src/{Viejo}.Api/` antes del cambio y a `api/src/SomosCotorra.Api/` después.
- Las demás son relativas a la raíz.
- Las líneas citadas son las de antes del cambio.

## Tabla de sustitución

Se aplica al código, a la documentación y también a los planes 001 a 005.

| Antes | Después | Dónde |
|---|---|---|
| `{Viejo}` (visible) | Cotorra | Interfaz, notificaciones, ventana, bandeja y documentos |
| `{VIEJO}` (etiqueta del rail) / letra de la marca | `COTORRA` / isotipo | `web/src/pages/AppLayout.tsx:113-114` |
| `api/{Viejo}.slnx` | `api/SomosCotorra.slnx` | Solución, CI y documentación |
| `{Viejo}.Api`, `{Viejo}.Gateway`, `{Viejo}.Api.Tests`, `{Viejo}.Gateway.Tests` | `SomosCotorra.Api`, `SomosCotorra.Gateway`, `SomosCotorra.Api.Tests`, `SomosCotorra.Gateway.Tests` | Carpetas, `.csproj`, espacios de nombres y `Dockerfile` |
| `{Viejo}DbContext`, `{Viejo}DbContextModelSnapshot` | `SomosCotorraDbContext`, `SomosCotorraDbContextModelSnapshot` | `Data/` y migraciones |
| `{viejo}_refresh` | `somoscotorra_refresh` | Cookie (`Auth/AuthEndpoints.cs:21`) |
| `{viejo}` (emisor, audiencia y prefijo de Redis) | `somoscotorra` | `Common/Options.cs:9-10,101`, `appsettings.json:11-12` |
| `name: {viejo}` / `name: {viejo}-prod` | `somoscotorra` / `somoscotorra-prod` | Compose |
| Base y usuario `{viejo}`; bucket `{viejo}-attachments` | `somoscotorra`; `somoscotorra-attachments` | Compose, copias y guía |
| `{VIEJO}_*` | `COTORRA_*` | Compose, LiveKit, Caddy, copias, escritorio, CI y documentación |
| `/var/backups/{viejo}` | `/var/backups/somoscotorra` | Copias |
| `{viejo}-web`, `{viejo}-desktop` (npm) | `somoscotorra-web`, `somoscotorra-desktop` | `package.json` y `package-lock.json` |
| `{viejo}.voice.input`, `{viejo}.voice.output`, `{viejo}.members.open` | `somoscotorra.voice.input`, `somoscotorra.voice.output`, `somoscotorra.members.open` | `localStorage` |
| `{viejo}-refresh` (Web Lock) | `somoscotorra-refresh` | `web/src/api/session.ts:12` |
| `{viejo}-e2ee-v1:<canal>` | `somoscotorra-e2ee-v1:<canal>` | `web/src/voice/e2ee.ts:33` |
| `app.{viejo}.desktop` | `app.somoscotorra.desktop` | `desktop/src-tauri/tauri.conf.json:5` |
| `{viejo}-desktop` / `{viejo}_desktop_lib` (Rust) | `somoscotorra-desktop` / `somoscotorra_desktop_lib` | `Cargo.toml`, `Cargo.lock`, `main.rs` |
| `{Viejo}_<versión>_x64-setup.exe` (NSIS) | `Cotorra_<versión>_x64-portable.exe` | Scripts, Caddy y documentación |
| Prefijos temporales `{viejo}-e2e-`, `{viejo}-hook-`, `{viejo}-desktop-test-`, `{viejo}_` | `somoscotorra-e2e-`, `somoscotorra-hook-`, `somoscotorra-desktop-test-`, `somoscotorra_` | Pruebas |
| Repositorio `{viejo}`, carpeta `d:\Desarrollo\{viejo}` | `somoscotorra`, `d:\Desarrollo\somoscotorra` | Usuario, al final |

## Hechos del código que condicionan el diseño

**Volumen y estado del árbol**

- La marca aparece en 190 archivos, unas 1 200 veces. Concentraciones principales:
  - las 7 migraciones, sus `Designer` y el snapshot (15 archivos, por los nombres de entidad, p. ej. `modelBuilder.Entity("{Viejo}.Api.Auth.User", …)`);
  - los planes 001 a 005 (unas 180 menciones; solo en `005-api-gateway/plan.md` hay 30).
- Cambios sin commitear:
  - modificados: `.claude/agents/implementador.md`, `.claude/agents/supervisor.md`, `.claude/hooks/require-agents.mjs`, `AGENTS.md`, `README.md`, `api/{Viejo}.slnx`, `plan-arquitectura-y-fases.md` y `web/src/voice/VoiceContext.tsx`;
  - sin seguimiento: el gateway y sus pruebas, `.claude/plans/005-api-gateway/`, este plan, `.claude/skills/`, `.claude/hooks/tests/require-agents.test.mjs`, `design/`, `desktop/sounds/`, `web/public/` (sonidos y `images/cotorra.png`) y los `sounds*` de `web/src/voice/`.
- El plan 005 tiene su incremento 2 pendiente de revisión (`.claude/plans/005-api-gateway/tasks.md:5`). El usuario commitea todo salvo `design/` (incremento 0).

**.NET**

- `api/{Viejo}.slnx:3-8` lista los cuatro proyectos. `api/Dockerfile:4-7,15` publica la API y arranca su `.dll`. CI usa la solución en `.github/workflows/ci.yml:36,39`.
- `RootNamespace` es explícito en los dos `.csproj` de `src/` (línea 8). Las pruebas referencian `..\..\src\{Viejo}.Api\{Viejo}.Api.csproj`.
- `Program.cs:139,158,265,285` usa el contexto. Las categorías de log escritas como texto están en `Account/AccountEndpoints.cs:156` y `Account/AvatarEndpoints.cs:58`.
- EF Core 10.0.16:
  - `Program.cs:262-265` migra al arrancar y las pruebas lo activan (`Support/ApiFactory.cs:42`);
  - sin `ConfigureWarnings`, `Migrate` falla con `PendingModelChangesWarning` si el snapshot no coincide con el modelo, así que la suite detecta un snapshot mal renombrado;
  - los ID de migración (`20261205043913_InitialCreate`, …) no contienen la marca;
  - el contexto no fija esquema ni nombres de tabla con la marca (`Data/{Viejo}DbContext.cs:12-14`).

**Identificadores de ejecución de la API**

- La cookie está en `Auth/AuthEndpoints.cs:21` y se lee en `:131` y `:146`.
  - Las pruebas la escriben a mano en `AccountTests.cs:35`, `AuthTests.cs:226` y `Support/ApiFactory.cs:173,192`.
  - En el gateway, en `RoutingTests.cs:45` y `Support/FakeBackend.cs:68`.
- El emisor y la audiencia están escritos a mano en `HubResilienceTests.cs:114`. `JwtValidationTests.cs:40-41,56` usa `Options.Issuer` y `Options.Audience`, y `:92,99` ya rechazan otro emisor y otra audiencia.
- El prefijo de Redis está en `Common/Options.cs:101` y lo usan `Program.cs:111`, `Realtime/RealtimeState.cs:21,33-36` y `Voice/VoiceState.cs:29`. Las pruebas lo sustituyen por uno aleatorio (`Support/ApiFactory.cs:69`).
- Sin la marca: las salas de LiveKit (`Voice/VoiceRooms.cs:6`), el hub, las rutas y los medidores (`Program.cs:249`, solo los de Microsoft). No hay `User-Agent` propio ni IndexedDB.

**Infraestructura**

- `infra/docker-compose.yml:1` e `infra/docker-compose.prod.yml:10` fijan el nombre del proyecto, y de él derivan los volúmenes (`docker-compose.yml:121-124`, `docker-compose.prod.yml:249-256`).
  - Un nombre nuevo crea volúmenes vacíos.
  - Cambiar solo `POSTGRES_DB` o `POSTGRES_USER` sobre un volumen que ya existe no renombra nada.
  - Al estar fijado el nombre, renombrar la carpeta raíz no afecta a los volúmenes.
- `backup.sh:40` vuelca con las variables del propio contenedor.
- `restore.sh:111` restaura con `--no-owner`.
- `restore.sh:40-46,124-126` restaura cada carpeta `minio/<bucket>` en el bucket del mismo nombre, así que en la copia hay que renombrar la carpeta del bucket anterior.
- `infra/backup-common.sh:6-11,22-23,58,61,77` define `{VIEJO}_COMPOSE_FILES`, `{VIEJO}_ENV_FILE`, `{VIEJO}_PROJECT`, `BACKUP_DIR` y `BACKUP_BUCKETS`. Con ellas, el script nuevo puede copiar la pila anterior.
- El `sed` de LiveKit usa `{VIEJO}_WEBHOOK_API_KEY` y, en producción, `{VIEJO}_TURN_DOMAIN`, en estos sitios:
  - `docker-compose.yml:101-107`;
  - `docker-compose.prod.yml:162-170`;
  - `infra/livekit.yaml:13`;
  - `infra/livekit.prod.yaml:2,13,22`.
- `infra/Caddyfile:98-110` sirve `/desktop/`: `latest.json` sin caché y el resto inmutable. Habla de «instaladores» (`:98,101`).
- `infra/PRODUCCION.md:294-319` describe la publicación con nombres NSIS.
- El dominio ya va parametrizado (`APP_DOMAIN`, `TURN_DOMAIN`).
- `infra/.env` (ignorado) tiene `MINIO_ROOT_USER` y una URL de LiveKit Cloud con la marca.

**Web**

- Textos visibles:
  - `web/index.html:7`, `web/src/pages/AuthPages.tsx:15` y `web/src/pages/AppLayout.tsx:113-114`;
  - `web/src/chat/UnreadContext.tsx:107` (título base desde `document.title`, `:52`);
  - `web/src/desktop/notify.ts:27-28`, `DesktopSection.tsx:87` y `UpdateNotice.tsx:45`.
- La marca del rail es `<span className="rail-logo-mark"><span>{letra}</span></span>`, con estilos en `web/src/styles.css:184-190`: un rombo girado 45° y su contenido contragirado.
- Identificadores técnicos: `web/package.json:2`, `web/package-lock.json:2,8`, `web/src/voice/devices.ts:4-5`, `web/src/pages/membersOpen.ts:6`, `web/src/api/session.ts:12` y `web/src/voice/e2ee.ts:33`. La sal es la del PBKDF2 y el `ratchetSalt` (`e2ee.ts:27-31`).
- Pruebas con la marca:
  - unitarias: `unread.test.ts:45-47`, `session.test.ts:105`, `UserSettingsPage.test.tsx:201`, `desktop/index.test.ts:62-63` y `desktop/notify.test.ts:9`;
  - e2e: `web/e2e/chat.spec.ts:183` y `web/e2e/voz.spec.ts:252`.
- `web/public/` tiene `sounds/` e `images/cotorra.png`. No hay favicon.
- La CSP permite `img-src 'self'` (`infra/Caddyfile:75`).

**Logotipo** (`web/public/images/cotorra.png`)

- PNG de 1024×1024 y unos 1,4 MB: fondo gris texturizado opaco con artefactos de compresión, el pájaro (cotorra verde) centrado arriba y la palabra «COTORRA» abajo (a partir de y ≈ 730).
- A 16-32 px, la palabra y la textura no se leen: hace falta un isotipo. El pájaro ocupa más o menos x 340-690 e y 210-680, así que un cuadrado de unos 500 px centrado en él lo contiene sin la palabra.
- `npx tauri icon` (CLI 2.13.0, en `desktop/node_modules`) acepta un PNG cuadrado y tiene `-o/--output` y `-p/--png <tamaños>`. Por defecto genera también iconos de móvil y `Square*`, que aquí sobran: hoy el proyecto solo tiene los siete de `desktop/src-tauri/icons/`.
- Recortar no necesita dependencias: basta con PowerShell 5.1 y `System.Drawing`, en un script del scratchpad fuera del repositorio.

**Escritorio**

- Configuración actual: `desktop/src-tauri/tauri.conf.json:3,5`, y el bloque `bundle` (`:24-34`) con `targets: ["nsis"]`, `createUpdaterArtifacts`, `windows.nsis` e `icon` (`:28`). Además, `plugins.updater` con `requireSignedVersion: true` y `windows.installMode`.
- `desktop/src-tauri/src/updater.rs`:
  - comprueba con el plugin oficial (`fetch_update`) y descarga con `download_verified`, que llama a `Update::download` (`:73-80`);
  - `tauri-plugin-updater` 2.12.0 verifica en `download` la firma minisign y la versión firmada (`src/updater.rs:680-750` del crate) antes de devolver los bytes;
  - `install_now` (`:142`) llama a `Update::install`, que en Windows escribe el `.exe` en un temporal y lo lanza como instalador NSIS (`extract_exe`, crate `src/updater.rs:994-1000`). Con un exe portable eso no sirve, y por eso se sustituye por un reemplazo propio;
  - el plugin busca en `latest.json` la plataforma `windows-x86_64-<instalador>` y, si no la hay, `windows-x86_64` (crate `src/updater.rs:608-637`). Con `--no-bundle` no hay tipo de bundle, así que se usa `windows-x86_64`, la clave que ya escribe `release-manifest.mjs` (`release-manifest.test.mjs:39`).
- `tauri signer sign` (CLI 2.13.0) admite `--app-version`, que mete la versión en el comentario firmado, como exige `requireSignedVersion`. `tauri build` admite `--no-bundle`.
- `tauri-plugin-single-instance` 2.5.5 guarda el mutex como recurso de la app y lo suelta en `cleanup_before_exit` (crate `src/platform_impl/windows.rs:36-56`, `src/lib.rs:60`). `tauri` 2.13.0 `AppHandle::cleanup_before_exit` vacía esos recursos (`src/app.rs:1218-1230`).
- `tauri::process::restart` relanza con los argumentos originales (`src/process.rs:74-89`). Si la app arrancó con `--minimized`, volvería oculta: el reinicio propio usa `--show` (`lib.rs:40`), como hacía el instalador (`updater.rs:55`, `installer_arg`).
- El inicio con Windows (`lib.rs:142-144`) registra el exe actual con `--minimized`. La instancia única va en `lib.rs:135`.
- Scripts: `desktop/scripts/build.mjs:6-40` (comprueba el `.sig` del NSIS), `minisign.mjs:22-54` (`checkRelease`, `signedVersion`), `release-manifest.mjs:5-110` (carpeta por defecto `bundle/nsis`, `:90-92`) y `release-manifest.test.mjs:30,39`.
- `desktop/src-tauri/gen/` no está versionado.

**Agentes, hooks, CI y documentación**

- `.claude/hooks/require-agents.mjs:80-105`: solo `implementador` modifica el repositorio (también `.claude/` y `.githooks/`) y `planificador` solo `.claude/plans/`.
- `.claude/settings.json` y `.claude/hooks/block-git-write.mjs` no contienen la marca.
- `AGENTS.md` solo permite a los agentes git de lectura: los movimientos se hacen con `Move-Item`.
- La marca aparece en:
  - `.claude/agents/{explorador,implementador,planificador,supervisor}.md` (líneas 8, 9, 9 y 9);
  - `.claude/skills/pruebas-api/SKILL.md:14-18`;
  - `.claude/hooks/tests/require-agents.test.mjs:126`;
  - `.githooks/tests/hooks.test.mjs:41,91` (partidos con `j()`; el `:91` necesita un dominio fuera de la lista de permitidos de `.githooks/lib/leak-rules.mjs:101`).
- CI no ejecuta la prueba de `.claude/hooks/tests/`.
- `.gitattributes` fuerza LF en `.githooks/*` e `infra/*.sh`. `core.autocrlf=true`. El `.csproj` de las pruebas de la API tiene BOM.
- El hook `commit-msg` admite `!` (`.githooks/lib/commit-message.mjs:7`).
- Documentación con la marca o con NSIS:
  - `README.md:1,113,139,145,148,207,219,225-226`;
  - `AGENTS.md:1,5,98,100,102`;
  - `desktop/README.md` (22 menciones y 17 de instalador o NSIS);
  - `infra/PRODUCCION.md` (18 menciones);
  - `design/rediseño/Chat Simplificado.dc.html:24,26,28`.
- `plan-arquitectura-y-fases.md` no contiene la marca. Su línea 91 menciona la firma de código «del instalador», que pasa a «del ejecutable».

## Incremento 0: prerrequisitos (usuario)

- T-01: cerrar el plan 005 y commitear todo lo pendiente **salvo `design/`**, que se queda sin commitear. Este plan también entra en ese commit.
- T-02: anotar la línea base (número de pruebas por suite) y parar la pila local sin `-v`.

## Incremento 1: estructura .NET (T-03 a T-07)

- **T-03, movimientos** con `Move-Item`, primero archivos y luego carpetas, tras borrar `bin/` y `obj/`:
  - la solución, las cuatro carpetas de proyecto y sus `.csproj`;
  - `Data/{Viejo}DbContext.cs` y `Data/Migrations/{Viejo}DbContextModelSnapshot.cs`.
- **T-04, sustituciones** con un script en el scratchpad que recibe una lista explícita de archivos de `api/`, conserva la BOM y los finales de línea, y reemplaza en este orden: `{Viejo}DbContext`, `{Viejo}.Api`, `{Viejo}.Gateway` y `{Viejo}.slnx`.
  - En las migraciones solo cambian `namespace`, `using`, `[DbContext(typeof(...))]` y los textos del modelo (`Entity("…")`, `HasOne("…")`, …). Ningún `[Migration("…")]` cambia.
- **T-05, rutas fuera de `api/`:** `api/Dockerfile`, `.github/workflows/ci.yml:36,39`, `README.md:113,139,145,148`, `AGENTS.md:100` y `.claude/skills/pruebas-api/SKILL.md:14-18`.
- **T-06, verificación:**
  - build sin avisos y `dotnet test` con la línea base;
  - `docker build -f api/Dockerfile api`;
  - `rg "Nex[o]ra" api` vacío; distingue mayúsculas, así que en minúsculas solo pueden quedar los identificadores del incremento 2;
  - opcional: `dotnet ef migrations has-pending-model-changes --project api/src/SomosCotorra.Api`.
- **T-07, revisión** de `supervisor`.

## Incremento 2: identificadores de ejecución de la API (T-08 a T-10)

- **T-08:**
  - la cookie, el emisor y la audiencia, y el prefijo de Redis (RF-05);
  - las pruebas que los escriben a mano y el prefijo de `Support/SharedPostgres.cs:23`;
  - en las pruebas de la API, mejor `AuthEndpoints.CookieName` que repetir el texto (el gateway no referencia la API, así que allí se escribe).
- **T-09:** `BrandIdentifiersTests.cs` (RNF-05). Las pruebas negativas usan nombres genéricos (`cookie_antigua_refresh`, `otro-emisor`), nunca el nombre anterior.
- **Efecto conocido:** las sesiones abiertas caducan. El estado efímero de Redis se reconstruye con los latidos y la reconciliación de voz.
- **T-10, revisión.**

## Incremento 3: infraestructura (T-11 a T-15)

- **T-11:**
  - los dos compose, los dos YAML de LiveKit, `infra/Caddyfile` (`:98-101,99`), `infra/.env.example:6` e `infra/env.prod.example:16,32,40`;
  - `{VIEJO}_DESKTOP_DIR` pasa a `COTORRA_DESKTOP_DIR` en todas partes en este incremento: también en `desktop/README.md`, `desktop/scripts/release-manifest.mjs:9,110` y `AGENTS.md:5`;
  - los comentarios de Caddy pasan de «instaladores» a «ejecutables portables».
- **T-12:** `infra/backup-common.sh`, con `COTORRA_*` y los valores por defecto nuevos. Se mantiene LF.
- **T-13:** `infra/PRODUCCION.md`, con las 18 menciones, la publicación del portable (`:294-319`) y la sección «Cambio de nombre a Cotorra» sin el nombre anterior:
  1. Descubrir el proyecto y el bucket anteriores (`docker compose ls -a`, `docker volume ls`).
  2. Con la pila anterior en marcha: `COTORRA_PROJECT=<proyecto-anterior> BACKUP_BUCKETS=<bucket-anterior> ./infra/backup.sh`.
  3. En la copia, renombrar `minio/<bucket-anterior>` a `minio/somoscotorra-attachments`.
  4. `docker compose -p <proyecto-anterior> -f infra/docker-compose.prod.yml down`, sin `-v`.
  5. Levantar la pila nueva. Crea volúmenes y certificados nuevos.
  6. `./infra/restore.sh <copia>`.
  7. Comprobar.
  8. Solo después, borrar los volúmenes de `<proyecto-anterior>`. Es irreversible.

  Incluye los efectos para los usuarios, la variante local opcional (`COTORRA_COMPOSE_FILES=infra/docker-compose.yml`) y el cambio de `APP_DOMAIN` y `TURN_DOMAIN` si cambia el dominio.
- **T-14, verificación:** `config -q` en desarrollo y en producción (variables ficticias en el scratchpad), `bash -n`, la pila local levantada (`/health` 200, LiveKit sano y volúmenes `somoscotorra_*`) y `docker build -f infra/caddy.Dockerfile .`. El implementador no borra volúmenes.
- **T-15, revisión.**

## Incremento 4: identidad gráfica (T-16 a T-19)

- **T-16, isotipo.** Un script PowerShell en el scratchpad, con `System.Drawing`:
  - recorta de `web/public/images/cotorra.png` un cuadrado de unos 500 px que contenga el pájaro entero y nada de la palabra;
  - lo escala a 1024×1024 con interpolación bicúbica;
  - lo guarda como `desktop/src-tauri/icons/source.png`, que sustituye al actual.

  El implementador comprueba el resultado visualmente (lo abre con Read) y ajusta el recorte. El fondo se queda.
- **T-17, iconos de escritorio:**
  - desde `desktop/`, `npx tauri icon src-tauri/icons/source.png -o <scratchpad>/iconos`;
  - se copian a `desktop/src-tauri/icons/` solo `32x32.png`, `128x128.png`, `128x128@2x.png`, `icon.png`, `icon.icns` e `icon.ico`;
  - lo demás (móvil, `Square*`, `StoreLogo`) se descarta.
- **T-18, recursos web:**
  - `web/public/favicon.ico` es copia del `icon.ico` generado;
  - `web/public/images/cotorra-isotipo-128.png` es copia de `128x128.png`;
  - el original `cotorra.png` se queda donde está y la interfaz no lo usa.
- **T-19, verificación y revisión:** `cargo build` en `desktop/src-tauri` (el icono se incrusta en el exe), `cargo test --locked`, `npm run build` en `web/` (los archivos llegan a `dist/`) y revisión de `supervisor`.

## Incremento 5: web (T-20 a T-24)

- **T-20, textos y logotipo:**
  - los textos de RF-01;
  - la marca del rail pasa a `<img src="/images/cotorra-isotipo-128.png" alt="" />` dentro de `.rail-logo-mark`, ajustando `web/src/styles.css:184-190` (el rombo se mantiene y la imagen se contragira y se recorta al contenedor);
  - en `AuthPages.tsx`, el isotipo decorativo junto al `<h1>`;
  - en `web/index.html`, `<link rel="icon" href="/favicon.ico" sizes="any">`.
- **T-21, identificadores técnicos:** RF-07, con `README.md:207`. `package-lock.json` se edita a mano.
- **T-22, pruebas:** las unitarias y las e2e con la marca, una aserción nueva del prefijo de la sal en `e2ee.test.ts` y otra de la imagen decorativa del rail donde haya pruebas del rail.
- **T-23, verificación:** `npm ci`, `npm run build`, `npm run lint`, `npm test`, la e2e completa con la pila del incremento 3 y `rg -i "nex[o]ra" web` vacío.
- **T-24, revisión.**

## Incremento 6: escritorio, marca (T-25 a T-29)

- **T-25:** `tauri.conf.json:3,5`, `Cargo.toml:2,4,10`, `src/main.rs:5` y `desktop/package.json:2,5`.
  - `desktop/package-lock.json:2,8` se edita a mano.
  - Antes, `cargo clean`. Después, `cargo check` sin `--locked`; en `Cargo.lock` solo debe cambiar la entrada raíz.
  - **Nunca** `cargo update` ni `npm install`.
- **T-26:** `{VIEJO}_*` pasa a `COTORRA_*` en `build.rs`, `origin.rs`, `updater.rs`, `lib.rs:33`, los tres scripts, `.github/workflows/ci.yml:73`, `AGENTS.md:102` y `README.md:219,226`. `{VIEJO}_TEST_INSTALLER` pasa a `COTORRA_TEST_EXE`.
- **T-27:** textos visibles y datos de prueba en `lib.rs:1,72,125,198,208-212`, `tray.rs:25,38`, `settings.rs:62`, `updater.rs:218,272`, `ui/index.html:1` y `build.rs:74`.
- **T-28, verificación:** `cargo fmt --check`, `cargo clippy --all-targets --locked -- -D warnings`, `cargo test --locked`, `npm ci` y `node --test scripts/*.test.mjs`.
- **T-29, revisión.**

## Incremento 7: escritorio portable (T-30 a T-35)

Diseño recomendado. Las alternativas se descartan por estos motivos:

- un zip añade un paso de extracción y no aporta nada a un exe que ya lleva todos sus recursos;
- empaquetar el runtime fijo de WebView2 son unos 180 MB por versión;
- mantener NSIS además del portable obliga a sostener dos canales.

- **T-30, configuración:**
  - `tauri.conf.json`: `bundle.active: false`; sin `targets`, `createUpdaterArtifacts` ni `windows.nsis`; se conserva `bundle.icon`;
  - en `plugins.updater` se quita `windows.installMode` y se conservan `pubkey: ""` y `requireSignedVersion: true`;
  - `updater.rs:51-56` deja de usar `installer_arg`.
- **T-31, compilación** (`desktop/scripts/build.mjs`):
  1. exige las tres variables (como ahora, con nombres `COTORRA_*`);
  2. ejecuta `tauri build --no-bundle --config <pubkey>`;
  3. copia `src-tauri/target/release/somoscotorra-desktop.exe` a `src-tauri/target/release/portable/Cotorra_<versión>_x64-portable.exe`;
  4. ejecuta `tauri signer sign --app-version <versión> <exe>`, que usa `TAURI_SIGNING_PRIVATE_KEY` y su contraseña del entorno y genera `<exe>.sig`;
  5. verifica con `checkRelease` (`minisign.mjs`).
- **T-32, manifiesto** (`release-manifest.mjs` y su prueba): carpeta por defecto `src-tauri/target/release/portable` y nombre `Cotorra_<versión>_x64-portable.exe`. La plataforma `windows-x86_64` y la verificación de versión firmada no cambian. Las pruebas cubren el nombre, la carpeta, la URL y el rechazo de una versión distinta.
- **T-33, reemplazo propio.** Un módulo nuevo, `desktop/src-tauri/src/portable.rs`, con funciones puras sobre rutas:
  - `replace_executable(target, bytes)`:
    1. crea `<target>.new` con `create_new`, escribe los bytes y hace `sync_all`; si falla, borra el `.new` y no toca nada;
    2. borra un `<target>.old` previo si existe;
    3. renombra `target` a `.old`;
    4. renombra `.new` a `target`; si falla, deshace el paso 3 y borra el `.new`;
  - `cleanup_previous(target)`, que borra `.old` en el mejor esfuerzo.

  `updater.rs`:
  - `install_now` toma lo pendiente;
  - calcula `std::env::current_exe()` antes de tocar nada;
  - llama a `replace_executable`;
  - si funciona: `app.cleanup_before_exit()`, `Command::new(target).arg(SHOW_ARG).spawn()` y `std::process::exit(0)`;
  - si falla: restaura lo pendiente y devuelve «No se pudo actualizar: mueve Cotorra a una carpeta con permiso de escritura (por ejemplo, %LOCALAPPDATA%\Programs\Cotorra) o descarga la versión nueva desde la web».

  `lib.rs`: en `setup`, `cleanup_previous` en un hilo tras unos segundos, para dar tiempo a que termine el proceso anterior. Sin dependencias nuevas, solo `std`. El flujo de la web (`get_pending_update`, `install_update`, salir de la voz antes) no cambia.
- **T-34, documentación.** Tras el incremento 6, en este incremento se hace toda la parte de escritorio y portable de la documentación:
  - **`desktop/README.md`**, con estos apartados:
    - qué significa portable;
    - carpeta recomendada y nombre `Cotorra.exe`;
    - WebView2 (incluido en Windows 11; en Windows 10, Evergreen Runtime);
    - SmartScreen (exe sin firma Authenticode: «Más información > Ejecutar de todas formas»);
    - posibles avisos del antivirus por el reemplazo;
    - inicio con Windows (si se mueve el exe, desactivar y activar);
    - datos en `%APPDATA%` y `%LOCALAPPDATA%` del identificador;
    - cómo dejar la app de escritorio anterior;
    - publicar una versión: `npm run build`, `npm run release:manifest`, subir a `COTORRA_DESKTOP_DIR` el exe y, al final, `latest.json`;
    - la clave de siempre;
    - el procedimiento de iconos;
    - la **lista de comprobación manual** nueva:
      1. primer arranque sin instalar;
      2. SmartScreen;
      3. instancia única con dos copias;
      4. inicio con Windows activado y desactivado;
      5. bandeja y notificaciones;
      6. push-to-talk;
      7. actualización de extremo a extremo de 0.1.0 a 0.1.1 (reemplazo, reinicio visible, `.old` borrado en el arranque siguiente);
      8. carpeta sin escritura, que da el mensaje de error y deja el exe intacto;
      9. `latest.json` con otra firma, que se rechaza;
      10. icono nuevo en el exe, la ventana y la bandeja.
  - `README.md:225` («instalador NSIS firmado» pasa a «ejecutable portable firmado»).
  - `AGENTS.md:5,98,102`: parte B del estado, CI que «no construye el portable» y comando `npm run build`.
  - `.github/workflows/ci.yml:74` (comentario).
  - `infra/PRODUCCION.md:294-319` y `plan-arquitectura-y-fases.md:91`.
- **T-35, verificación y revisión:**
  - `cargo fmt --check`, `cargo clippy --all-targets --locked -- -D warnings` y `cargo test --locked`, con las pruebas nuevas de `portable.rs` (RF-10);
  - `node --test scripts/*.test.mjs`;
  - sin variables, `npm run build` falla nombrando `COTORRA_APP_URL`;
  - el exe portable firmado lo construye y prueba el usuario (incremento 9);
  - revisión de `supervisor`, que debe mirar con detalle el reemplazo y el reinicio (RNF-04).

## Incremento 8: documentación, agentes, hooks, planes y barrido (T-36 a T-41)

- **T-36:** `README.md:1`, `AGENTS.md:1` y lo que quede de ambos. Sin ninguna nota sobre el nombre anterior.
- **T-37:**
  - `.claude/agents/*.md` («de Cotorra»);
  - `.claude/hooks/tests/require-agents.test.mjs:126` (`somoscotorra-hook-`);
  - `.githooks/tests/hooks.test.mjs:41` (`postgres://somoscotorra:` partido con `j()`) y `:91` (`j("soporte", "@", "somoscotorra.com")`, dato de prueba del escáner que no fija el dominio).

  Lo hace `implementador`. Los agentes cambian desde la sesión siguiente.
- **T-38, planes 001 a 005:** el mismo script y la misma tabla de sustitución, con una lista explícita de archivos de esas carpetas. Se revisa el diff para que no cambie nada más.
- **T-39, `design/`:** `Chat Simplificado.dc.html:24,26,28` (`title="Cotorra"`, marca y `COTORRA`). La marca puede ser una «c» o el isotipo; por defecto, «c», para no añadir recursos a una maqueta. Las imágenes binarias no se tocan. `design/` sigue sin commitear.
- **T-40, barrido y verificación completa:**
  - RNF-02 sin coincidencias: `rg -n -i "nex[o]ra"`, `rg --files | rg -i "nex[o]ra"` y la variante `--no-ignore`, que solo devuelve `infra/.env`;
  - las ocho comprobaciones de «Verificación»;
  - `git diff --stat` revisado.
- **T-41, revisión.**

## Incremento 9: pasos del usuario al final (T-42 a T-47)

No los ejecuta ningún agente. Se hacen cuando todo está commiteado. Sustituye `{viejo}` por el nombre anterior en minúsculas.

- **T-42, commits:** uno por incremento, tras cada revisión aprobada. Cada vez: `git add -A`, `git status` (movimientos como `renamed`, `design/` fuera) y `git commit`.
- **T-43, remoto:**
  1. En GitHub, Settings > General > Repository name: `somoscotorra` (o `gh repo rename somoscotorra --repo <usuario>/{viejo}`).
  2. `git remote set-url origin https://github.com/<usuario>/somoscotorra.git`
  3. `git remote -v` y `git fetch origin`.
- **T-44, carpeta** (PowerShell):
  1. `docker compose -f d:\Desarrollo\{viejo}\infra\docker-compose.yml down`
  2. Cerrar VS Code, Claude Code, Vite, `dotnet` y `cargo`.
  3. `Rename-Item -Path d:\Desarrollo\{viejo} -NewName somoscotorra`
  4. `Copy-Item -Recurse "$env:USERPROFILE\.claude\projects\d--Desarrollo-{viejo}" "$env:USERPROFILE\.claude\projects\d--Desarrollo-somoscotorra"` (copiar, no mover, hasta comprobar que la memoria carga).
  5. `cargo clean` en `desktop\src-tauri`; borrar `api\**\bin`, `api\**\obj`, `web\node_modules\.vite`, `web\dist` y `TestResults`.
  6. `git config core.hooksPath` debe devolver `.githooks`.
- **T-45, Docker y `.env`:**
  - `docker compose ls -a` y `docker volume ls` para localizar la pila anterior;
  - `docker compose -p {viejo} -f infra/docker-compose.yml down -v` (irreversible; los datos de desarrollo son desechables);
  - `docker image rm {viejo}-api` (opcional);
  - en `infra/.env`, `MINIO_ROOT_USER=somoscotorra` (volumen nuevo);
  - la URL de LiveKit Cloud solo cambia si se renombra ese proyecto;
  - con un despliegue: la guía de `infra/PRODUCCION.md` y, en el `.env` del servidor, `COTORRA_DESKTOP_DIR`.
- **T-46, escritorio:**
  1. Desinstalar la app anterior (Configuración > Aplicaciones) y, si se quiere, borrar `%APPDATA%\app.{viejo}.desktop` y `%LOCALAPPDATA%\app.{viejo}.desktop`.
  2. Compilar con `COTORRA_APP_URL`, `COTORRA_UPDATER_PUBKEY` (el mismo `.pub`) y `TAURI_SIGNING_PRIVATE_KEY` (la misma clave, que nunca entra en el repositorio).
  3. Copiar el exe a `%LOCALAPPDATA%\Programs\Cotorra\Cotorra.exe`.
  4. Pasar la lista de comprobación manual de `desktop/README.md`, con la publicación de una 0.1.1 de prueba.
- **T-47, logotipo definitivo (no bloqueante):** cuando haya un isotipo limpio (PNG cuadrado con transparencia o SVG), sustituir `desktop/src-tauri/icons/source.png` y repetir T-17 y T-18 (`implementador` y `supervisor`). Commit: `feat: sustituir el isotipo provisional por el definitivo`.

## Pendiente no bloqueante

El isotipo provisional es un recorte del logotipo con su fondo gris texturizado y sus artefactos de compresión: a 16-32 px se verá como un cuadrado gris con un pájaro verde. Para un icono nítido, el usuario debería entregar el pájaro sin fondo (PNG cuadrado con transparencia, mejor de 1024 px, o SVG). No bloquea nada: T-47 lo sustituye cuando llegue.

## Archivos afectados

| Área | Archivos |
|---|---|
| .NET | Solución, las cuatro carpetas de proyecto y sus `.csproj`; todos los `.cs` de `api/src/*` y `api/tests/*`; las 7 migraciones, sus `Designer` y el snapshot; `appsettings.json`; `api/Dockerfile`; nuevo `BrandIdentifiersTests.cs` |
| Infraestructura | `infra/docker-compose.yml`, `infra/docker-compose.prod.yml`, `infra/livekit.yaml`, `infra/livekit.prod.yaml`, `infra/Caddyfile`, `infra/.env.example`, `infra/env.prod.example`, `infra/backup-common.sh`, `infra/PRODUCCION.md` |
| Recursos gráficos | `desktop/src-tauri/icons/*` (7 archivos), nuevos `web/public/favicon.ico` y `web/public/images/cotorra-isotipo-128.png` |
| Web | `web/index.html`, `web/package.json`, `web/package-lock.json`, `web/src/pages/{AuthPages,AppLayout}.tsx`, `web/src/pages/membersOpen.ts`, `web/src/styles.css`, `web/src/chat/UnreadContext.tsx`, `web/src/desktop/{notify.ts,DesktopSection.tsx,UpdateNotice.tsx}`, `web/src/voice/{devices,e2ee}.ts`, `web/src/api/session.ts`, sus pruebas y `web/e2e/{chat,voz}.spec.ts` |
| Escritorio | `desktop/package.json`, `desktop/package-lock.json`, `desktop/ui/index.html`, `desktop/scripts/{build,minisign,release-manifest,release-manifest.test}.mjs`, `desktop/src-tauri/{tauri.conf.json,Cargo.toml,Cargo.lock,build.rs}`, `desktop/src-tauri/src/{lib,main,origin,settings,tray,updater}.rs`, nuevo `desktop/src-tauri/src/portable.rs`, `desktop/README.md` |
| CI | `.github/workflows/ci.yml` |
| Documentación | `README.md`, `AGENTS.md`, `plan-arquitectura-y-fases.md` (línea 91) |
| Agentes, hooks y planes | `.claude/agents/*.md`, `.claude/skills/pruebas-api/SKILL.md`, `.claude/hooks/tests/require-agents.test.mjs`, `.githooks/tests/hooks.test.mjs`, `.claude/plans/001-…` a `005-…` (todos sus `.md`) |
| Diseño (sin commitear) | `design/rediseño/Chat Simplificado.dc.html` |
| Sin cambios | `.claude/settings.json`, `.claude/hooks/{block-git-write,require-agents,plan-mode}.mjs`, `.githooks/` salvo su prueba, `infra/grafana/`, `infra/prometheus.yml`, `infra/caddy.Dockerfile`, `web/public/images/cotorra.png` |
| Del usuario | `infra/.env`, `.env` del servidor, remoto, carpeta raíz, `~/.claude/projects/…`, isotipo definitivo |

## Riesgos y mitigación

| Riesgo | Mitigación |
|---|---|
| Un reemplazo masivo toca lo que no debe | Listas explícitas de archivos por incremento; se excluyen `node_modules`, `target`, `bin`, `obj` y `dist`; se revisan `git diff --stat` y el diff completo con `supervisor`. |
| Snapshot de EF incoherente | Mismo reemplazo literal en el modelo y en las migraciones. La suite migra al arrancar y EF Core 10 falla con `PendingModelChangesWarning`. |
| Pérdida de datos al cambiar el proyecto de Compose | Los datos locales son desechables (decisión del usuario). Para un despliegue: copia y restauración, sin borrar nada antes de comprobar. |
| Restauración con el bucket anterior | Paso explícito para renombrar la carpeta del bucket en la copia. |
| LiveKit no arranca porque los nombres del `sed` no coinciden | Se renombran a la vez y se verifica con la pila levantada. |
| Archivos de bloqueo regenerados | `cargo check` y edición a mano del npm, verificados con `--locked` y `npm ci`. |
| BOM o finales de línea alterados | El script conserva los bytes de cabecera y el separador de cada archivo; `bash -n` y `.gitattributes`. |
| El reemplazo portable deja la app sin ejecutable | Orden de escritura seguro (`.new` completo y sincronizado antes de renombrar), vuelta atrás si falla el renombrado final, pruebas de cada rama y comprobación manual. |
| Carrera de instancia única al reiniciar | `cleanup_before_exit` suelta el mutex antes de lanzar el exe nuevo (hecho verificado en el código del plugin). Además va en la comprobación manual. |
| El exe está en una carpeta sin escritura (Program Files) u OneDrive | Mensaje claro y la actualización sigue pendiente. La guía recomienda `%LOCALAPPDATA%\Programs\Cotorra`. |
| WebView2 ausente en Windows 10: la app no arranca, sin mensaje | Requisito documentado con el enlace al Evergreen Runtime. Va en la comprobación manual. |
| SmartScreen o antivirus con un exe sin firma Authenticode que se reemplaza a sí mismo | Documentado. La firma de código sigue pendiente (`plan-arquitectura-y-fases.md:91`). |
| `requireSignedVersion` rechaza el portable firmado a mano | `tauri signer sign --app-version` y verificación con `checkRelease` en `build.mjs` antes de publicar. |
| Isotipo poco nítido a tamaño pequeño | Pendiente no bloqueante, T-47. |
| La memoria de Claude Code no carga tras renombrar | Se copia la carpeta de proyecto (T-44). |
| Se cuela el nombre anterior en archivos nuevos (pruebas negativas, guías) | Marcadores genéricos y barrido `rg -i "nex[o]ra"` sin excepciones en archivos versionados. |

## Verificación

1. `dotnet build api/SomosCotorra.slnx` sin avisos y `dotnet test api/SomosCotorra.slnx` con Docker.
2. `docker build -f api/Dockerfile api` y `docker build -f infra/caddy.Dockerfile .`
3. `docker compose -f infra/docker-compose.yml config -q`, la configuración de producción con variables ficticias, `bash -n infra/*.sh` y la pila local con `/health` 200.
4. Desde `web/`: `npm ci`, `npm run build`, `npm run lint`, `npm test` y `npm run test:e2e` (con la pila).
5. Desde `desktop/src-tauri`: `cargo fmt --check`, `cargo clippy --all-targets --locked -- -D warnings` y `cargo test --locked`. Desde `desktop/`: `npm ci` y `node --test scripts/*.test.mjs`.
6. `node --test .githooks/tests/hooks.test.mjs`, `node --test .claude/hooks/tests/require-agents.test.mjs` y `node .githooks/scan-leaks.mjs --all`.
7. `rg -n -i "nex[o]ra"` vacío y `rg --files | rg -i "nex[o]ra"` vacío. Con `--no-ignore` (y sin `node_modules`, `target`, `bin`, `obj`, `dist` ni `TestResults`), solo `infra/.env`.
8. Número de pruebas por suite igual o mayor que la línea base.

Lo verifica el usuario: el exe portable firmado y la lista de comprobación manual de `desktop/README.md` (T-46).

## Orden de entrega

Cada incremento lo hace `implementador`, lo revisa `supervisor` (con la petición literal, las respuestas del usuario, este plan y el informe completo; máximo dos vueltas y luego se consulta al usuario) y lo commitea el usuario antes del siguiente. Los mensajes no llevan `Co-Authored-By` ni atribución a una IA.

| Incremento | Contenido | Mensaje de commit propuesto |
|---|---|---|
| 0 | Plan 005 cerrado, todo commiteado salvo `design/`, línea base | Los del trabajo pendiente |
| 1 | Estructura .NET | `refactor(api): renombrar la solución, los proyectos y los espacios de nombres a SomosCotorra` |
| 2 | Identificadores de ejecución de la API | `refactor(api)!: renombrar la cookie de sesión, el emisor del JWT y el prefijo de Redis a somoscotorra` |
| 3 | Infraestructura y guía de migración | `build(infra)!: renombrar los proyectos de compose, la base, el bucket y las variables a somoscotorra y COTORRA_` |
| 4 | Isotipo, iconos y favicon | `feat: añadir el isotipo de Cotorra, los iconos de escritorio y el favicon` |
| 5 | Web | `feat(web)!: cambiar la marca a Cotorra con su logotipo y los identificadores locales a somoscotorra` |
| 6 | Escritorio: marca | `feat(desktop)!: cambiar la marca a Cotorra y el identificador de la app a app.somoscotorra.desktop` |
| 7 | Escritorio portable | `feat(desktop)!: distribuir la app como ejecutable portable con auto-update firmado` |
| 8 | Documentación, agentes, hooks, planes y barrido | `docs: cambiar la marca a Cotorra en la documentación, los agentes, los hooks y los planes` |
| 9 | Remoto, carpeta, Docker, escritorio (usuario) | Sin commit, salvo T-47 |

Los incrementos 1 y 2 solo tocan `api/` y sus rutas en la documentación. El 3 va antes del 5, porque la e2e usa la pila nueva. El 4 va antes del 5 y del 6, que usan el isotipo y los iconos. El 7 depende del 6. El 8 cierra con el barrido sin excepciones en archivos versionados. El 9 llega cuando todo está commiteado, como pidió el usuario.
