# Cambio de marca a Cotorra: requisitos

Documentos relacionados: [intent.md](intent.md) · [plan.md](plan.md) · [tasks.md](tasks.md)

Notación de marcadores (`{Viejo}`, `{viejo}`, `{VIEJO}`) y patrón de búsqueda (`rg -i "nex[o]ra"`): ver [intent.md](intent.md). Las rutas de la API son relativas a `api/src/SomosCotorra.Api/` (`api/src/{Viejo}.Api/` antes del cambio).

Convención de nombres:

- **Cotorra**: lo visible (`COTORRA` en la etiqueta del rail).
- **`somoscotorra`**: los identificadores técnicos.
- **`SomosCotorra`**: .NET.
- **`COTORRA_*`**: las variables de entorno.

## Requisitos funcionales

### RF-01 Nombre visible en la web

El cliente web muestra «Cotorra» en:

- el título del documento (`web/index.html:7`) y el encabezado de las páginas de acceso (`web/src/pages/AuthPages.tsx:15`);
- la etiqueta del rail (`web/src/pages/AppLayout.tsx:114`, `COTORRA`);
- el título de las notificaciones del navegador (`web/src/chat/UnreadContext.tsx:107`) y de escritorio (`web/src/desktop/notify.ts:27-28`);
- los textos de escritorio en la web (`web/src/desktop/DesktopSection.tsx:87`, `web/src/desktop/UpdateNotice.tsx:45`).

Criterios de aceptación:

- Dado el cliente compilado, cuando se abre `/login`, entonces el título de la pestaña es «Cotorra» y el encabezado dice «Cotorra».
- Dado un usuario con sesión, cuando mira el rail, entonces ve la etiqueta `COTORRA` y el enlace sigue llamándose «Inicio» (`aria-label`).
- Dada una mención con las notificaciones activas, cuando llega, entonces la notificación se titula «Cotorra».
- Dado un canal con no leídos, entonces el título sigue el formato `(N) Cotorra` (`web/src/chat/unread.ts:120`).

### RF-02 Logotipo, favicon e iconos

A partir de `web/public/images/cotorra.png` se deriva un isotipo cuadrado (el pájaro sin la palabra). El isotipo se usa en:

- el favicon de la web;
- la marca del rail y la página de acceso;
- los iconos de la app de escritorio.

Criterios de aceptación:

- Existe `desktop/src-tauri/icons/source.png` (isotipo, 1024×1024).
- A partir de él, `npx tauri icon` regenera los archivos de `desktop/src-tauri/tauri.conf.json:28` (`32x32.png`, `128x128.png`, `128x128@2x.png`, `icon.icns`, `icon.ico`). `icon.png` se conserva regenerado y no se añade ningún otro archivo (ni de móvil ni `Square*`).
- Existen `web/public/favicon.ico`, copia del `icon.ico` generado, y `web/public/images/cotorra-isotipo-128.png`. `web/index.html` declara `<link rel="icon" href="/favicon.ico" sizes="any">`.
- Dado un usuario con sesión, cuando mira el rail, entonces la marca es el isotipo (`<img>` decorativo con `alt=""`) en lugar de una letra. Dado `/login`, el isotipo aparece junto al encabezado, también decorativo.
- Las imágenes se sirven desde el propio origen: la CSP no cambia (`img-src 'self'`, `infra/Caddyfile:75`).
- Ningún recurso de la interfaz carga el original de 1,4 MB.

### RF-03 Nombre visible en la app de escritorio

La app Tauri se llama «Cotorra» en:

- el nombre de producto (`desktop/src-tauri/tauri.conf.json:3`);
- el título de la ventana (`desktop/src-tauri/src/lib.rs:72`);
- el aviso de que sigue en ejecución (`lib.rs:125`) y el error de arranque (`lib.rs:198`);
- la bandeja (`desktop/src-tauri/src/tray.rs:25,38`);
- la página local (`desktop/ui/index.html:1`);
- las descripciones (`desktop/package.json:5`, `desktop/src-tauri/Cargo.toml:4`, `desktop/src-tauri/build.rs:74`);
- el nombre del ejecutable publicado.

Criterios de aceptación:

- `rg -n "Cotorra" desktop/src-tauri/src/lib.rs desktop/src-tauri/src/tray.rs` encuentra los textos de ventana y bandeja.
- `rg -i "nex[o]ra" desktop` no devuelve nada (respeta `.gitignore`).

### RF-04 Proyectos y espacios de nombres .NET

- La solución pasa a `api/SomosCotorra.slnx`.
- Los proyectos pasan a `api/src/SomosCotorra.Api/SomosCotorra.Api.csproj`, `api/src/SomosCotorra.Gateway/SomosCotorra.Gateway.csproj`, `api/tests/SomosCotorra.Api.Tests/SomosCotorra.Api.Tests.csproj` y `api/tests/SomosCotorra.Gateway.Tests/SomosCotorra.Gateway.Tests.csproj`.
- `RootNamespace`, los espacios de nombres, los `using`, las categorías de log escritas como texto (`Account/AccountEndpoints.cs:156`, `Account/AvatarEndpoints.cs:58`), el contexto (`SomosCotorraDbContext`), el snapshot y las migraciones usan `SomosCotorra`.
- `api/Dockerfile` (líneas 4-7 y 15) y las rutas de CI y de la documentación se actualizan.

Criterios de aceptación:

- `dotnet build api/SomosCotorra.slnx` compila sin avisos (`TreatWarningsAsErrors`).
- Con Docker en marcha, `dotnet test api/SomosCotorra.slnx` pasa con el mismo número de pruebas por proyecto que la línea base.
- Dada una base creada con las migraciones existentes, cuando la API arranca con `Database:MigrateOnStartup=true`, entonces no aplica ninguna migración ni lanza `PendingModelChangesWarning`. Los ID de las migraciones no cambian.
- `docker build -f api/Dockerfile api` construye la imagen, con `ENTRYPOINT` `SomosCotorra.Api.dll`.

### RF-05 Identificadores de ejecución de la API

- Cookie de refresh: `somoscotorra_refresh` (`Auth/AuthEndpoints.cs:21`). Su ruta `/api/auth` no cambia.
- Emisor y audiencia por defecto: `somoscotorra` (`Common/Options.cs:9-10`, `appsettings.json:11-12`).
- Prefijo por defecto de Redis: `somoscotorra` (`Common/Options.cs:101`). El canal del backplane pasa a `somoscotorra:signalr` (`Program.cs:111`).
- Bases temporales de las pruebas: prefijo `somoscotorra_` (`api/tests/SomosCotorra.Api.Tests/Support/SharedPostgres.cs:23`).

Criterios de aceptación:

- Dado un inicio de sesión correcto, cuando la API responde, entonces el `Set-Cookie` se llama `somoscotorra_refresh`, con `path=/api/auth`, `httponly` y `samesite=strict`.
- Dado un access token emitido por la API, entonces `iss` y `aud` valen `somoscotorra`.
- Dada una petición de refresh que solo trae una cookie con otro nombre (por ejemplo `cookie_antigua_refresh`), cuando llega a `POST /api/auth/refresh`, entonces la respuesta es 401 y no se emite ningún token (`Auth/AuthEndpoints.cs:128-137`).
- Dado un token bien firmado con otro emisor o audiencia, entonces `GET /api/me` da 401. Ya lo cubren `JwtValidationTests.cs:92,99`.
- Dadas unas `RedisOptions` sin configurar, entonces `Prefix` vale `somoscotorra`.
- Las pruebas del gateway que comprueban que el `Set-Cookie` pasa intacto usan el nombre nuevo (`RoutingTests.cs:45`, `Support/FakeBackend.cs:68`).

### RF-06 Infraestructura y variables de entorno

- Proyectos de Compose: `somoscotorra` (`infra/docker-compose.yml:1`) y `somoscotorra-prod` (`infra/docker-compose.prod.yml:10`).
- Base y usuario de PostgreSQL: `somoscotorra`. Bucket: `somoscotorra-attachments`. `MINIO_ROOT_USER=somoscotorra` en los ejemplos.
- `{VIEJO}_WEBHOOK_API_KEY`, `{VIEJO}_TURN_DOMAIN`, `{VIEJO}_DESKTOP_DIR`, `{VIEJO}_COMPOSE_FILES`, `{VIEJO}_ENV_FILE` y `{VIEJO}_PROJECT` pasan a `COTORRA_*` en los dos compose, `infra/livekit.yaml:13`, `infra/livekit.prod.yaml:2,13,22`, `infra/Caddyfile:99`, `infra/env.prod.example` y `infra/backup-common.sh`.
- Las copias van por defecto a `/var/backups/somoscotorra`, con el bucket `somoscotorra-attachments`.
- Los comentarios de Caddy y de `infra/PRODUCCION.md` hablan del ejecutable portable, no de instaladores.

Criterios de aceptación:

- `docker compose -f infra/docker-compose.yml config -q` pasa con `infra/.env`.
- `docker compose -f infra/docker-compose.prod.yml --env-file <ficticio> config -q` pasa con un archivo de variables ficticio fuera del repositorio.
- Con la pila local levantada, `GET http://localhost:8080/health` da 200, LiveKit arranca (el `sed` sustituye `${COTORRA_WEBHOOK_API_KEY}`) y existen los volúmenes `somoscotorra_postgres-data`, `somoscotorra_redis-data` y `somoscotorra_minio-data`.
- `bash -n infra/backup.sh infra/restore.sh infra/backup-common.sh` no da errores, y los tres siguen con LF.

### RF-07 Identificadores técnicos de la web

- Paquete: `somoscotorra-web` (`web/package.json:2`, `web/package-lock.json:2,8`).
- Claves de `localStorage`: `somoscotorra.voice.input`, `somoscotorra.voice.output` (`web/src/voice/devices.ts:4-5`) y `somoscotorra.members.open` (`web/src/pages/membersOpen.ts:6`).
- Bloqueo web del refresh: `somoscotorra-refresh` (`web/src/api/session.ts:12`).
- Sal del E2EE: `somoscotorra-e2ee-v1:<canal>` (`web/src/voice/e2ee.ts:33`, documentada en `README.md:207`).

Criterios de aceptación:

- Dado un dispositivo de entrada elegido, cuando se guarda, entonces queda en `localStorage["somoscotorra.voice.input"]` (`web/src/pages/UserSettingsPage.test.tsx:201`, `web/e2e/voz.spec.ts:252`).
- Dadas dos pestañas que refrescan a la vez, entonces piden el bloqueo `somoscotorra-refresh` (`web/src/api/session.test.ts:105`).
- Dado un canal, entonces `e2eeSalt(id)` empieza por `somoscotorra-e2ee-v1:`, y siguen valiendo `web/src/voice/e2ee.test.ts:27-28`.
- `npm run build`, `npm run lint` y `npm test` pasan, y la e2e completa pasa con la pila local.

### RF-08 Identificadores técnicos de la app de escritorio

- `identifier`: `app.somoscotorra.desktop` (`tauri.conf.json:5`).
- Crate `somoscotorra-desktop` y biblioteca `somoscotorra_desktop_lib` (`Cargo.toml:2,10`, `src/main.rs:5`, `Cargo.lock:2361`).
- Paquete npm: `somoscotorra-desktop` (`desktop/package.json:2`, `desktop/package-lock.json:2,8`).
- Variables `COTORRA_APP_URL`, `COTORRA_UPDATER_PUBKEY`, `COTORRA_APP_ORIGIN`, `COTORRA_UPDATER_ENDPOINT` y `COTORRA_TEST_*`, en `build.rs`, `origin.rs`, `updater.rs`, `lib.rs`, los scripts, sus pruebas y `.github/workflows/ci.yml:73`.
- La versión sigue en `0.1.0`. La clave pública del updater es el mismo `.pub`.

Criterios de aceptación:

- En `desktop/src-tauri` pasan `cargo fmt --check`, `cargo clippy --all-targets --locked -- -D warnings` y `cargo test --locked`.
- En `Cargo.lock` solo cambia la entrada del propio paquete.
- En `desktop/` pasan `npm ci` y `node --test scripts/*.test.mjs`. Sin `COTORRA_APP_URL`, `npm run build` falla con un mensaje que la nombra.

### RF-09 Distribución portable

La app se publica como un ejecutable suelto, `Cotorra_<versión>_x64-portable.exe`, sin instalador.

- `npm run build` hace lo siguiente:
  1. exige `COTORRA_APP_URL`, `COTORRA_UPDATER_PUBKEY` y `TAURI_SIGNING_PRIVATE_KEY`;
  2. ejecuta `tauri build --no-bundle`;
  3. copia `target/release/somoscotorra-desktop.exe` a `target/release/portable/Cotorra_<versión>_x64-portable.exe`;
  4. lo firma con `tauri signer sign --app-version <versión>`;
  5. verifica el `.sig` con `scripts/minisign.mjs`.
- `npm run release:manifest` lee esa carpeta y escribe `latest.json` con la plataforma `windows-x86_64` y la URL `<COTORRA_APP_URL>/desktop/Cotorra_<versión>_x64-portable.exe`.
- `tauri.conf.json` deja de configurar NSIS (`bundle.active: false`, sin `targets`, `createUpdaterArtifacts` ni `windows.nsis`), pero conserva `bundle.icon` para el icono del exe. `plugins.updater.windows.installMode` desaparece.

Criterios de aceptación:

- Dadas las tres variables, cuando se ejecuta `npm run build` en Windows, entonces queda el exe firmado y su `.sig`, y la verificación pasa. Lo comprueba el usuario, porque la clave privada solo la tiene él.
- `node --test scripts/*.test.mjs` cubre el nombre `Cotorra_<versión>_x64-portable.exe`, la carpeta `target/release/portable` por defecto, la URL del manifiesto y el rechazo de una firma con otra versión.
- El exe arranca sin instalación en una máquina con WebView2 y guarda sus datos en `%APPDATA%\app.somoscotorra.desktop`.

### RF-10 Auto-update del ejecutable portable

- La app sigue comprobando `latest.json` (a los 45 s y cada 6 h, `desktop/src-tauri/src/updater.rs:31-32`) y descarga con `Update::download`, que verifica la firma minisign con la clave fijada al compilar y la versión firmada (`requireSignedVersion`).
- Al instalar (`install_now`, `updater.rs:142`), en lugar de `Update::install`, la app hace lo siguiente:
  1. calcula la ruta del exe con `std::env::current_exe()` **antes** de tocar nada;
  2. escribe los bytes verificados en `<exe>.new`, en la misma carpeta;
  3. renombra `<exe>` a `<exe>.old` (sustituye un `.old` anterior);
  4. renombra `<exe>.new` a `<exe>`;
  5. libera los recursos (`AppHandle::cleanup_before_exit`, que suelta el mutex de instancia única);
  6. lanza `<exe> --show` (`SHOW_ARG`, `lib.rs:40`) y termina.
- Si falla el paso 2, no toca nada. Si falla el paso 4, deshace el paso 3. En ambos casos la actualización sigue pendiente y la web recibe un error que pide mover el exe a una carpeta con escritura o descargarlo a mano.
- Al arrancar, borra `<exe>.old` si existe, sin que un fallo afecte a la app.

Criterios de aceptación:

- Pruebas de Rust (en carpetas temporales) de la función de reemplazo:
  - camino exitoso: contenido nuevo y `.old` presente;
  - el `.old` anterior se sustituye;
  - si no se puede crear `.new`, el original queda intacto;
  - si falla el renombrado final, se restaura el original;
  - la limpieza borra el `.old` y no falla si no existe.
- Siguen pasando las pruebas de `updater.rs`: solo se instala lo pendiente y una vez, la comprobación contra un servidor local y la de firma real opcional, con `COTORRA_TEST_EXE`, `COTORRA_TEST_SIG` y `COTORRA_TEST_VERSION`.
- Dada una versión 0.1.1 publicada en una prueba manual, cuando la app 0.1.0 la detecta y se pulsa «Actualizar y reiniciar», entonces el exe se reemplaza, la app vuelve a abrirse visible con la versión 0.1.1 y, en el arranque siguiente, el `.old` desaparece. Esto va en la lista de comprobación manual.
- Dado un `latest.json` con una firma de otra clave o de otra versión, entonces no queda nada pendiente ni se toca el exe.

### RF-11 Documentación, agentes, hooks y planes

Usan la marca nueva, sin ninguna mención del nombre anterior:

- `README.md`, `AGENTS.md`, `desktop/README.md`, `infra/PRODUCCION.md` y `.claude/skills/pruebas-api/SKILL.md`;
- los cuatro agentes de `.claude/agents/`;
- `.claude/hooks/tests/require-agents.test.mjs:126` y `.githooks/tests/hooks.test.mjs:41,91`;
- los planes `.claude/plans/001-…` a `005-…`;
- `design/rediseño/Chat Simplificado.dc.html:24,26,28`.

`AGENTS.md` y `README.md` describen la distribución portable y su auto-update.

Criterios de aceptación:

- Los comandos documentados existen y funcionan con las rutas nuevas.
- `node --test .githooks/tests/hooks.test.mjs` y `node --test .claude/hooks/tests/require-agents.test.mjs` pasan, y `node .githooks/scan-leaks.mjs --all` no da hallazgos.
- `.claude/settings.json` y `.claude/hooks/block-git-write.mjs` no aparecen en `git diff`.

### RF-12 Guía de migración y de corte, sin el nombre anterior

`infra/PRODUCCION.md` gana una sección «Cambio de nombre a Cotorra». La guía nombra el despliegue anterior con marcadores (`<proyecto-anterior>`, `<bucket-anterior>`, `<copia>`) e indica cómo descubrirlos (`docker compose ls -a`, `docker volume ls`).

Pasos: copia con la pila anterior, renombrado de la carpeta del bucket en la copia, pila nueva, restauración, comprobación y, solo después, borrado de los volúmenes anteriores. También recoge los efectos: todos vuelven a iniciar sesión, se pierden las preferencias locales y se cambia a la app portable.

`desktop/README.md` explica cómo dejar la app de escritorio anterior: desinstalarla y, si se quiere, borrar sus carpetas de datos, descritas como «las carpetas `%APPDATA%` y `%LOCALAPPDATA%` del identificador anterior».

Criterios de aceptación:

- Dada una copia de la pila anterior, cuando se siguen los pasos, entonces `restore.sh` la restaura en la pila nueva (`pg_restore --no-owner`, `infra/restore.sh:111`) con el bucket `somoscotorra-attachments`.
- La guía avisa de que el borrado es irreversible, no contiene credenciales y `rg -i "nex[o]ra" infra desktop` no devuelve nada.

### RF-13 Pasos del usuario al final

Tras el último incremento, el usuario recibe los comandos exactos para:

- renombrar el repositorio en GitHub y actualizar `origin`;
- renombrar la carpeta local y copiar la memoria de Claude Code;
- limpiar los artefactos con rutas absolutas;
- parar y borrar la pila anterior de Docker;
- revisar su `infra/.env`;
- dejar la app de escritorio anterior y probar la portable con la lista de `desktop/README.md`.

Criterios de aceptación:

- Tras los pasos, `git remote -v` apunta al repositorio nuevo, `git fetch origin` funciona y `git config core.hooksPath` sigue en `.githooks`.
- Desde `d:\Desarrollo\somoscotorra`, las verificaciones de [plan.md](plan.md) pasan.
- Ningún paso usa `--no-verify`, cambia `core.hooksPath` ni pide a un agente hacer commit o push.

## Requisitos no funcionales

### RNF-01 Sin cambios de comportamiento fuera de lo pedido

Solo cambian los nombres y los dos requisitos nuevos: portable (RF-09, RF-10) y logotipo (RF-02). No cambian:

- las rutas HTTP, los eventos de SignalR ni sus cargas;
- el esquema de la base;
- la CSP;
- las dependencias (NuGet, npm, Cargo).

Criterios de aceptación:

- El número de pruebas de cada suite es igual o mayor que la línea base, sin `Skip` ni pruebas borradas.
- No se añaden paquetes a ningún manifiesto.

### RNF-02 Ninguna mención del nombre anterior

Criterios de aceptación:

- `rg -n -i "nex[o]ra"` desde la raíz no devuelve nada. Respeta `.gitignore`, así que incluye `design/`, que no está ignorado.
- `rg --files | rg -i "nex[o]ra"` no devuelve nada.
- `rg -n -i "nex[o]ra" --no-ignore -g '!**/node_modules/**' -g '!**/target/**' -g '!**/bin/**' -g '!**/obj/**' -g '!**/dist/**' -g '!TestResults/**'` solo devuelve `infra/.env` (ver excepciones).
- Excepciones admitidas, ninguna en un archivo versionado:
  1. **El historial de git** (contenido y mensajes de commits anteriores): cambiarlo exige reescribir la historia y forzar el push, algo destructivo y prohibido por `AGENTS.md`.
  2. **La URL de `origin` en `.git/config`**, hasta que el usuario renombre el remoto al final (RF-13).
  3. **Los artefactos ignorados** (`node_modules/.vite`, `dist`, `target`, `bin`, `obj`, `TestResults`): se regeneran y el usuario los borra (RF-13).
  4. **El `infra/.env` local** (ignorado): el valor de la URL de LiveKit Cloud es el nombre de un proyecto externo que solo cambia si el usuario lo renombra en ese servicio.
  5. **Las imágenes binarias de `design/`** (`.thumbnail`, `uploads/*.png`), sin commitear, que pueden mostrar el nombre dibujado: `rg` no lo ve y regenerarlas es opcional.

### RNF-03 Archivos de bloqueo y codificación

- En `package-lock.json` y `Cargo.lock` solo cambian las entradas del propio paquete.
- Se conservan la BOM, los finales de línea y `.gitattributes` (LF en `.githooks/*` e `infra/*.sh`).

Criterios de aceptación:

- `git diff --stat` no muestra archivos reescritos enteros por los finales de línea.
- `npm ci` y `cargo test --locked` pasan sin regenerar los archivos de bloqueo.

### RNF-04 Seguridad y secretos

- La clave privada del updater no se regenera ni cambia, y no entra en el repositorio.
- El reemplazo portable solo escribe bytes ya verificados por `Update::download`.
- No se añaden credenciales ni `scan-ignore`.

Criterios de aceptación:

- `node .githooks/scan-leaks.mjs --all` pasa.
- `install_now` no acepta nada que no sea la actualización pendiente verificada, como hoy (`updater.rs:135-139`).
- `desktop/README.md` dice que `COTORRA_UPDATER_PUBKEY` y `TAURI_SIGNING_PRIVATE_KEY` son la misma pareja de claves de siempre, cualquiera que sea el nombre de sus archivos.

### RNF-05 Pruebas de los identificadores de ejecución de la API

Criterios de aceptación:

- Una clase nueva, `api/tests/SomosCotorra.Api.Tests/BrandIdentifiersTests.cs`, con `[NotInParallel(nameof(BrandIdentifiersTests))]`, cubre las cinco categorías obligatorias y la sexta de `.claude/skills/pruebas-api/SKILL.md`:
  1. el login emite `somoscotorra_refresh` y el token lleva `iss` y `aud` `somoscotorra`;
  2. los valores por defecto de `JwtOptions` y `RedisOptions`;
  3. el refresh con la cookie nueva rota correctamente;
  4. con solo una cookie de otro nombre, el refresh da 401;
  5. un token con otro emisor da 401 aunque esté bien firmado;
  6. con `RedisOptions` por defecto, las claves de `Realtime/RealtimeState.cs:33-36` empiezan por `somoscotorra:`, sin romper el aislamiento de `Support/ApiFactory.cs:69`.
- Las pruebas no contienen el nombre anterior y usan TUnit, sin `Skip` ni `Retry`.

### RNF-06 Historial y commits

Criterios de aceptación:

- Los movimientos se hacen con el sistema de archivos. Tras `git add -A`, salen como `renamed`.
- Hay un commit por incremento, que hace el usuario con Conventional Commits y sin atribución a una IA. Los mensajes propuestos están en [plan.md](plan.md).
- `design/` no se commitea.
- Ningún agente ejecuta `git mv`, `git add`, `commit` ni `push`.

### RNF-07 Revisión por incremento

Criterios de aceptación:

- Cada incremento termina con la revisión de `supervisor`, que recibe la petición literal, las respuestas del usuario, este plan y el informe completo del `implementador`.
- Tras dos rechazos del mismo incremento, se consulta al usuario.
