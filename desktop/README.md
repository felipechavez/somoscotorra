# Cotorra de escritorio (Tauri v2)

La ventana carga la **web remota** (`https://APP_DOMAIN` en producción); no se empaqueta el frontend. Rust solo aporta lo nativo:
push-to-talk global, bandeja del sistema, notificaciones, inicio con Windows y una sola instancia. Windows es la plataforma objetivo
(WebView2); el código no usa nada exclusivo de Windows, pero solo se prueba ahí. Se distribuye como un **ejecutable portable** (un
`.exe` suelto, sin instalador) que se actualiza solo con el updater oficial de Tauri: los paquetes van firmados y los sirve Caddy
desde la propia web (ver «Actualizaciones» y «Publicar una versión»).

## Qué significa «portable»

- Se descarga `Cotorra_<versión>_x64-portable.exe`, se guarda donde se quiera y se ejecuta. No hay instalador, ni asistente, ni
  permisos de administrador, ni entrada en «Aplicaciones».
- «Portable» significa aquí **sin instalación**, no «en un USB»: los datos no van junto al ejecutable sino en el perfil del usuario
  (ver «Datos de la aplicación»), así que mover o actualizar el exe no cierra la sesión.
- Para actualizarse, la app **reemplaza su propio ejecutable** (ver «Actualizaciones»); por eso la carpeta donde esté debe permitir
  escribir al usuario.

### Carpeta recomendada

`%LOCALAPPDATA%\Programs\Cotorra\Cotorra.exe`. Es una carpeta del usuario con permiso de escritura y no la sincroniza OneDrive.
Descarga `Cotorra_<versión>_x64-portable.exe` y guárdalo como `Cotorra.exe`; las actualizaciones conservan ese nombre. Evita
`Program Files` (sin escritura para el usuario) y carpetas sincronizadas (OneDrive puede bloquear el archivo mientras lo reemplaza).

### Requisitos del equipo

- **WebView2.** Windows 11 lo incluye. En Windows 10 hay que instalar el
  [Evergreen Runtime de WebView2](https://developer.microsoft.com/microsoft-edge/webview2/) de Microsoft antes del primer arranque; sin
  él la app no abre ventana y no muestra ningún mensaje. No hay instalador que lo instale por ti.
- **SmartScreen.** El exe no lleva firma Authenticode (la firma de código sigue pendiente, ver `../plan-arquitectura-y-fases.md`),
  así que Windows puede mostrar «Windows protegió su PC» la primera vez. Pulsa **Más información > Ejecutar de todas formas**.
  La firma que verifica el updater es otra (minisign) y no la reconoce SmartScreen.
- **Antivirus.** Un ejecutable sin firma Authenticode que se renombra y se reemplaza a sí mismo (`Cotorra.exe.old`, `Cotorra.exe.new`)
  puede levantar avisos heurísticos en algunos antivirus. Si ocurre, añade la carpeta como excepción.
- **Inicio con Windows.** La opción (Configuración de usuario > Escritorio) registra la **ruta actual** del exe. Si lo mueves,
  desactívala y vuelve a activarla para que apunte a la ruta nueva. La instancia única va por el identificador de la app, no por la
  ruta.

### Datos de la aplicación

Las guarda el perfil del usuario, con el identificador `app.somoscotorra.desktop`:

- `%APPDATA%\app.somoscotorra.desktop\settings.json`: ajustes de escritorio (sin secretos; un archivo corrupto se ignora).
- `%LOCALAPPDATA%\app.somoscotorra.desktop`: el perfil de WebView2, con la cookie de sesión.

### Dejar la app de escritorio anterior

La versión anterior se instalaba con un instalador y tenía otro identificador, así que **no se actualiza** a la portable: son dos
aplicaciones distintas y las sesiones no se comparten.

1. Desinstala la app de escritorio anterior en Configuración > Aplicaciones.
2. Si quieres borrar sus datos, elimina las carpetas `%APPDATA%` y `%LOCALAPPDATA%` del identificador anterior
   (`%APPDATA%\<identificador-anterior>` y `%LOCALAPPDATA%\<identificador-anterior>`). Es opcional.
3. Descarga el portable y colócalo en la carpeta recomendada. Vuelve a iniciar sesión.

## Comandos

Requisitos de desarrollo: Node 22 y Rust estable (con MSVC en Windows). Desde `desktop/`:

```
npm ci
npm run dev      # tauri dev: espera al Vite de web/ (http://localhost:5173) y abre la ventana contra él
npm run build    # ejecutable portable firmado en src-tauri/target/release/portable/ (necesita las variables de abajo)
npm run release:manifest   # genera latest.json junto al exe firmado (ver «Publicar una versión»)
npm run test:scripts   # pruebas de los scripts de publicación
```

- La URL de la web se fija **al compilar** con `COTORRA_APP_URL` (solo el origen, sin ruta). Por defecto, `http://localhost:5173`
  (el `npm run dev` de `web/`; levántalo antes, junto a la API del compose). `npm run build` **exige** `COTORRA_APP_URL` con HTTPS:
  `COTORRA_APP_URL=https://app.example.com npm run build` (en PowerShell: `$env:COTORRA_APP_URL = "https://app.example.com"`).
  Cambiar la variable recompila el crate.
- `npm run build` exige además `COTORRA_UPDATER_PUBKEY` (la clave pública del updater: el contenido del archivo `.pub`, una línea en
  base64) y, para firmar el ejecutable, `TAURI_SIGNING_PRIVATE_KEY` (y `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`). La clave
  pública se inyecta al compilar (la lee `build.rs`, que rechaza un valor vacío, mal formado o que sea la clave privada) y el
  endpoint se deriva de la URL de la web: `${COTORRA_APP_URL}/desktop/latest.json`. Nada de esto se versiona. Ver «Publicar una versión».
- `npm run build` hace `tauri build --no-bundle` (sin instalador: `bundle.active` es `false` en `tauri.conf.json`), copia
  `src-tauri/target/release/somoscotorra-desktop.exe` a `src-tauri/target/release/portable/Cotorra_<versión>_x64-portable.exe`, lo
  firma con `tauri signer sign --app-version <versión>` (la versión va dentro del comentario firmado, que exige
  `requireSignedVersion`) y verifica el `.sig` con la clave pública.
- Rust (desde `desktop/src-tauri`): `cargo fmt --check`, `cargo clippy --all-targets --locked -- -D warnings` y `cargo test --locked`
  (es lo que ejecuta el job `desktop` del CI, en `windows-latest`, junto con `node --test ../scripts`; ver `.github/workflows/ci.yml`).
  El CI no construye el portable.
- En equipos con poca memoria virtual, limita la compilación: `CARGO_BUILD_JOBS=2`.

Estructura: `src-tauri/` (Rust: `lib.rs` ventana y arranque, `commands.rs` comandos del puente, `ptt.rs`, `tray.rs`, `settings.rs`,
`updater.rs`, `portable.rs` reemplazo del exe, `rate_limit.rs`, `webview_policy.rs`, `origin.rs`; `build.rs` valida las variables y
genera la capacidad), `scripts/` (`build.mjs`, `minisign.mjs` y `release-manifest.mjs`, que genera `latest.json`) y `ui/` (carpeta
mínima que Tauri exige como `frontendDist`; la ventana no la usa).

### Iconos

Los iconos salen de `src-tauri/icons/source.png` (imagen cuadrada propia, 1024x1024). Para regenerarlos, desde `desktop/`:

```
npx tauri icon src-tauri/icons/source.png -o C:\ruta\fuera\del\repo\iconos
```

El comando genera además iconos de móvil y `Square*`, que aquí sobran: **copia a `src-tauri/icons/` solo estos seis archivos**
(`bundle.icon` de `tauri.conf.json` los usa para el icono del exe, la ventana y la bandeja): `32x32.png`, `128x128.png`,
`128x128@2x.png`, `icon.png`, `icon.icns` e `icon.ico`. Si quieres actualizar también el de la web, `web/public/favicon.ico` es copia
de `icon.ico` y `web/public/images/cotorra-isotipo-128.png` es copia de `128x128.png`.

## Seguridad

- **IPC con contenido remoto.** Tauri inyecta `window.__TAURI__` (`withGlobalTauri`) en la página remota, pero cada comando se valida
  contra las capacidades. `build.rs` genera en `OUT_DIR` la capacidad `remote-app` con `remote.urls` = el origen exacto de
  `COTORRA_APP_URL` (`https://app.example.com/*`) y solo estos permisos: los siete comandos propios (`get_settings`, `set_settings`,
  `notify`, `set_tray_state`, `quit_app`, `get_pending_update`, `install_update`) y `core:event:allow-listen/unlisten`. En
  producción la capacidad lleva `"local": false` (no vale para las URL locales de la app; en desarrollo Tauri trata el `devUrl`
  como local, así que ahí se deja activa). Ni shell, ni fs, ni http, ni los plugins del lado web, **tampoco el del updater**: la
  web no puede consultar ni instalar actualizaciones por su cuenta (verificado: `plugin:notification|notify`, `plugin:global-shortcut|register`, `plugin:autostart|enable`, `plugin:event|emit`,
  `plugin:window|close` se rechazan con «not allowed»; el permiso `updater:*` simplemente no está concedido, igual que los de esos plugins; su rechazo en la ventana real está en la lista manual). Otra página, aunque llegara a cargarse, no tiene IPC.
- **Navegación.** Todo lo que sale del origen se cancela y se abre en el navegador del sistema (solo `http`, `https` y `mailto`; el
  resto se bloquea). Las ventanas emergentes (`window.open`, `target=_blank`) nunca se crean. LiveKit (`wss`) y MinIO (`https`) son
  peticiones de la página, no navegaciones, y no se ven afectadas. Verificado en la ventana real: `location.href` externo,
  `window.open`, enlace `_blank` y `file://`.
- **Permisos de WebView2.** Micrófono solo si la página que lo pide es la web de la app; cámara, geolocalización, notificaciones del
  navegador, lectura del portapapeles y el resto se deniegan (verificado). La captura de pantalla (`getDisplayMedia`) no pasa por ese
  evento: WebView2 muestra su selector de ventana/pantalla (verificado) con la opción «Compartir con audio del sistema».
  **Limitación:** el manejador de permisos de WebView2 que expone Tauri no recibe el origen de quien pide el permiso, así que la
  comprobación usa la URL actual de la ventana. Una página de otro origen (p. ej. un iframe) podría pedirlo mientras la ventana
  está en la web de la app. Se mitiga porque la CSP de producción (`infra/Caddyfile`) no deja incrustar iframes de otros orígenes
  (`default-src 'self'`, sin `frame-src` ajeno) y la navegación fuera del origen se cancela; no hay otra barrera.
- **Inicio de sesión con Keycloak (`/idp`).** En modo `oidc`, «Entrar» lleva a `https://APP_DOMAIN/idp/...` y la API devuelve a la app por
  `/api/auth/oidc/callback`: todo es **el mismo origen**, así que la ventana no sale al navegador del sistema (la comparación de origen de `origin.rs` lo
  deja pasar). La consecuencia es que el puente nativo (los siete comandos de arriba) también alcanza las páginas de `/idp`, que llevan una CSP con
  `'unsafe-inline'` (riesgo aceptado con el mismo origen; ver [../infra/PRODUCCION.md](../infra/PRODUCCION.md), «CSP propia de `/idp`»). La versión
  publicada del escritorio entra sin actualizarse. Pruébalo a mano antes del corte (abajo).
- **Una sola instancia:** una segunda se cierra y enfoca la primera (verificado).
- **CSP y `ipc.localhost`.** En Windows Tauri llama al IPC con `fetch("http://ipc.localhost/<comando>")`. La CSP de producción
  (`infra/Caddyfile`) no lo permite en `connect-src`: el primer `fetch` se bloquea (una violación en la consola) y Tauri cae
  **automáticamente** a `postMessage`, que no pasa por la CSP; el resto de llamadas ya no intentan el `fetch`. Verificado con la
  CSP de producción: `window.__TAURI__` existe, `invoke` y `listen` funcionan y solo hay esa violación. No se ha ampliado la CSP
  para todos los navegadores por un aviso en consola; ver [../infra/PRODUCCION.md](../infra/PRODUCCION.md).
- **El reemplazo solo escribe bytes verificados.** `Update::download` comprueba la firma minisign con la clave pública fijada al
  compilar y la versión firmada antes de devolver nada; `install_update` solo actúa sobre esa actualización pendiente y nunca
  recibe una URL ni un archivo.

## Funciones

- **Push-to-talk.** Atajo global (Configuración de usuario > Escritorio), por defecto `Ctrl+Alt+Mayús+Espacio`: lleva modificadores
  porque un atajo global se lo quita a las demás aplicaciones, evita `Ctrl+Alt+letra` (es AltGr+letra y escribe caracteres) y
  `Ctrl+Alt+Espacio` (lo usan otras aplicaciones; en la máquina de pruebas ya estaba ocupado). Se puede usar cualquier atajo con
  modificador o una tecla F1–F24; no hay botones de ratón. Con PTT activo el micrófono está cerrado salvo mientras se mantiene el
  atajo, y no se abre al entrar a la sala: la **primera** pulsación de cada sesión tarda unos instantes (abrir y publicar el micro)
  y puede cortar las primeras sílabas. Respeta el silencio de servidor, silenciar/ensordecer y el cifrado E2EE; al soltar o perder la
  conexión se silencia. Si el atajo está ocupado por otra aplicación, se avisa y el micrófono sigue funcionando como siempre.
- **Bandeja.** Menú: Abrir, Silenciar/Activar micro (solo en llamada; refleja el estado real) y Salir. Cerrar la ventana la oculta; la
  primera vez se explica con una notificación. «Salir» avisa a la web, que sale de la sala con limpieza y pide el cierre (si no
  responde en 3 s, se cierra igualmente).
- **Notificaciones nativas.** Con la ventana sin foco: menciones (por defecto) y, opcionalmente, cualquier mensaje. Texto: «X te ha
  mencionado en #canal», sin el contenido del mensaje. Un clic en la notificación enfoca la ventana (el plugin lo informa en
  Windows mientras el aviso está en pantalla, no cuando ya pasó al Centro de actividades). En desarrollo Windows las atribuye a
  otra identidad de aplicación; la versión portable no registra un acceso directo en el menú Inicio, así que comprueba que los
  avisos aparecen (punto 5 de la lista manual).
- **Inicio con Windows** (desactivado por defecto): clave `Run` del usuario con la ruta del exe y `--minimized`: arranca oculto en la
  bandeja. Pruébalo solo con el exe portable en su carpeta definitiva (en desarrollo registraría el ejecutable de `target/debug`) y,
  si mueves el exe, desactívalo y actívalo de nuevo.
- **Menú contextual del navegador desactivado** (Atrás, Guardar como, Inspeccionar…): el clic derecho no hace nada salvo en
  campos de texto y con texto seleccionado (cortar/copiar/pegar). Lo aplica la web (`web/src/desktop/contextMenu.ts`).
- **Actualizaciones.** Con el updater oficial de Tauri (`tauri-plugin-updater`, versión fijada). La comprobación la hace solo Rust
  (la web no tiene los permisos del plugin): 45 s después de arrancar y cada 6 h pide `${COTORRA_APP_URL}/desktop/latest.json`. Si
  anuncia una versión mayor, descarga el ejecutable y verifica su firma con la clave pública fijada al compilar (y que la versión
  firmada coincida con la anunciada: `requireSignedVersion`, contra bajadas de versión). Solo entonces avisa a la web (evento
  `update-available`; un aviso discreto con «Actualizar y reiniciar») y añade «Actualizar a X y reiniciar» al menú de la bandeja.
  Al aceptar, la web sale de la sala de voz con limpieza (como «Salir») y llama a `install_update`, que solo instala la
  actualización pendiente ya verificada (no recibe URL ni archivo). Si la web no responde en 4 s desde la bandeja, se instala
  igualmente. Los fallos (sin red, 404, firma inválida) se anotan en stderr (solo el motivo) y no afectan a la app; se reintenta en
  el siguiente ciclo. Desactivado en desarrollo y sin clave. Mientras se descarga y verifica, el paquete está en memoria; no se
  escribe nada en disco hasta instalar.
  - **Reemplazo del ejecutable** (`src-tauri/src/portable.rs`). La app no usa `Update::install` (que lanzaría el exe descargado
    como si fuera un instalador): calcula la ruta de su exe con `current_exe()` **antes** de tocar nada y, en su carpeta:
    1. escribe los bytes verificados en `Cotorra.exe.new` y los sincroniza a disco; si falla, borra el `.new` y no toca nada;
    2. borra un `Cotorra.exe.old` previo, si lo hay;
    3. renombra `Cotorra.exe` a `Cotorra.exe.old` (Windows permite renombrar un exe en ejecución);
    4. renombra `Cotorra.exe.new` a `Cotorra.exe`; si falla, deshace el paso 3 y borra el `.new`.

    Si algo falla, el exe queda como estaba, la actualización sigue pendiente y la web recibe «No se pudo actualizar: mueve Cotorra a
    una carpeta con permiso de escritura (por ejemplo, `%LOCALAPPDATA%\Programs\Cotorra`) o descarga la versión nueva desde la web».
    Si funciona, la app suelta sus recursos (`cleanup_before_exit`, que libera el mutex de instancia única), lanza el exe nuevo con
    `--show` y termina; `--show` gana a `--minimized` para que tras pulsar «Actualizar» la ventana quede visible aunque la app
    hubiera arrancado oculta con el inicio de Windows. A los pocos segundos del siguiente arranque borra el `.old`, sin que un
    fallo afecte a la app.
- **Ajustes de escritorio** (se cambian en Configuración de usuario > Escritorio; el engranaje del rail abre esa página) en
  `%APPDATA%\app.somoscotorra.desktop\settings.json`. El WebView2 guarda su perfil (cookie de sesión incluida) en
  `%LOCALAPPDATA%\app.somoscotorra.desktop`.

## Publicar una versión (auto-update)

Los ejecutables se firman con una clave de minisign que genera la CLI de Tauri. **La clave privada nunca entra en el
repositorio.** Si se pierde (o se filtra y hay que cambiarla), las instalaciones existentes **no podrán actualizarse**: solo
aceptan paquetes firmados con la clave pública con la que se compilaron, así que habría que pedir a todos que descarguen a mano
una versión nueva compilada con otra clave. Guarda la privada y su contraseña en un gestor de secretos, con copia de seguridad fuera
del repositorio y del servidor. Para la publicación automática hay además una copia como secret de GitHub Actions (no sustituye a la
copia de seguridad: un secret no se puede volver a leer).

### Publicación automática (GitHub Actions)

Las releases salen de la rama `release`: `.github/workflows/release.yml` se ejecuta con cada push a ella, no a `main`.

1. Para publicar, pasa `main` a `release` con un PR (o un merge local que envías tú). Fusiónalo con **merge commit**, nunca con
   squash ni rebase: release-please necesita los commits originales y las dos ramas no deben divergir.
2. release-please mantiene en `release` un PR «chore(release): release X.Y.Z» con la versión nueva en `desktop/` y `web/` y las
   notas en `CHANGELOG.md`, calculadas a partir de los Conventional Commits (mientras la versión sea 0.x, `feat` y los cambios
   incompatibles suben la menor y `fix` el parche).
3. Al **fusionar** ese PR crea el tag (`X.Y.Z`, sin «v») y la release de GitHub.
4. El job de escritorio compila y firma el portable en `windows-latest` y adjunta a la release el exe, su `.sig` y `latest.json`.
5. **Trae `release` a `main`** (PR de `release` a `main`, o merge local), también con merge commit: así `main` recibe la versión
   nueva y `CHANGELOG.md`. Hazlo después de cada release y no borres la rama `release` al fusionar (ojo si está activado
   «Automatically delete head branches»).
6. Con el despliegue automático activado (variable de repositorio `COTORRA_DEPLOY_ENABLED`; preparación en
   [../infra/PRODUCCION.md](../infra/PRODUCCION.md#despliegue-automático-al-publicar-una-release)), el job `deploy` actualiza el VPS a
   esa versión y sube el exe y `latest.json`. Sin él, la subida es manual: descarga los archivos de la release y haz el paso 5 de
   «Publicación manual».

Si el job de escritorio falla, corrige la causa y usa **Re-run failed jobs** (no «Re-run all jobs»: la release ya existe y el job se
saltaría). Re-run usa el workflow y el código del mismo commit, así que solo sirve para fallos de configuración o pasajeros; un fallo
del código se corrige publicando otra versión.

Si release-please llega a crear la release pero su job falla después, repetirlo **no** activa el job de escritorio (ya no hay
release nueva que crear) y la release queda sin archivos. Salida: compila en local desde el tag (`git fetch --tags`,
`git checkout X.Y.Z` y los pasos 3 y 4 de «Publicación manual») y adjúntalos desde `desktop/`, con `latest.json` al final:

```
gh release upload X.Y.Z src-tauri/target/release/portable/Cotorra_X.Y.Z_x64-portable.exe src-tauri/target/release/portable/Cotorra_X.Y.Z_x64-portable.exe.sig
gh release upload X.Y.Z src-tauri/target/release/portable/latest.json
```

Configuración en GitHub, una sola vez:

- **Settings > Actions > General > Workflow permissions:** activa «Allow GitHub Actions to create and approve pull requests».
- **Settings > Environments:** crea el entorno `release` y, en «Deployment branches and tags», permite solo la rama `release`.
- Secrets del entorno `release` (no del repositorio, para que el límite a `release` se aplique): `TAURI_SIGNING_PRIVATE_KEY` (contenido
  del archivo de la clave privada) y `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (si la clave tiene contraseña). Usa **la pareja de claves de
  siempre**.
- Variables del entorno `release` (o del repositorio): `COTORRA_APP_URL` (origen HTTPS de la web, p. ej. `https://app.example.com`) y
  `COTORRA_UPDATER_PUBKEY` (contenido del `.pub`).

`ci.yml` solo corre en push y PR a `main`: **no corre** en el PR de `main` a `release`, ni en el PR de release, ni en los envíos a
`release`, y la publicación no lo espera. Antes de pasar `main` a `release`, comprueba que `main` esté en verde. La versión y el
`CHANGELOG.md` del PR de release pasan por CI por primera vez al traerlos a `main` (paso 5).

### Publicación manual (en local)

Sigue valiendo, por ejemplo sin GitHub Actions. No la mezcles con la automática para la misma versión, y deja la subida de versión en
manos de release-please si usas sus PR.

**La clave de siempre.** Este cambio de nombre no genera ninguna clave nueva: `COTORRA_UPDATER_PUBKEY` y `TAURI_SIGNING_PRIVATE_KEY`
son la **misma pareja de claves** que ya se usaba, cualquiera que sea el nombre de sus archivos. Si una compilación usa otra
pareja, las instalaciones existentes rechazarán la actualización.

1. **Generar la clave (solo si no existe ya)**, fuera del repositorio:
   `npx tauri signer generate -w C:\ruta\fuera\del\repo\somoscotorra-updater.key` (pide una contraseña). Crea la privada
   (`somoscotorra-updater.key`) y la pública (`somoscotorra-updater.key.pub`). Guarda ambas y la contraseña con copia de seguridad.
   Si ya tienes la pareja de siempre, úsala tal cual.
2. **Subir la versión**, igual en tres sitios: `version` en `src-tauri/tauri.conf.json`, en `src-tauri/Cargo.toml` (y `Cargo.lock`, que
   se actualiza al compilar) y en `package.json`. El script de publicación se niega a continuar si no coinciden. Debe ser mayor
   que la anterior (semver). Con la publicación automática este paso lo hace el PR de release.
3. **Compilar y firmar**, desde `desktop/`, con todo por entorno (PowerShell; ajusta los nombres de archivo a los de tu pareja de claves):
   ```
   $env:COTORRA_APP_URL = "https://app.example.com"
   $env:COTORRA_UPDATER_PUBKEY = (Get-Content C:\ruta\fuera\del\repo\somoscotorra-updater.key.pub -Raw)
   $env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content C:\ruta\fuera\del\repo\somoscotorra-updater.key -Raw)
   $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "<contraseña>"   # la que elegiste al generarla
   npm run build
   ```
   Salen `Cotorra_<versión>_x64-portable.exe` y `Cotorra_<versión>_x64-portable.exe.sig` en `src-tauri/target/release/portable/`.
   Cierra la sesión de PowerShell (o borra las variables) al terminar. `COTORRA_UPDATER_PUBKEY` debe ser **siempre la misma** clave
   pública en todas las versiones.
4. **Generar `latest.json`** (solo Node, sin dependencias; lee el `.sig` y arma la URL pública):
   `npm run release:manifest -- --notes "Qué cambia en esta versión"` (con `COTORRA_APP_URL` y `COTORRA_UPDATER_PUBKEY` definidas;
   `--out` elige la carpeta de salida y `--bundle` la carpeta donde están el exe y su `.sig`, por defecto `portable`). Antes de
   escribir nada verifica el `.sig` con la clave pública (igual que hace `npm run build` al terminar): si la pubkey no es la pareja
   de la clave que firmó, o la versión firmada no es la del exe, falla con un mensaje claro, porque con las claves cruzadas ninguna
   instalación podría actualizarse. Escribe `latest.json` junto al exe:
   `{ "version", "notes", "pub_date", "platforms": { "windows-x86_64": { "signature", "url" } } }`, con la URL
   `<COTORRA_APP_URL>/desktop/Cotorra_<versión>_x64-portable.exe`.
5. **Subir al servidor**, a `COTORRA_DESKTOP_DIR` (por defecto `infra/desktop-releases/` en el servidor; ver
   [../infra/PRODUCCION.md](../infra/PRODUCCION.md)): primero el exe, **al final** `latest.json`. El `.sig` es opcional en el servidor:
   la firma que usa el updater ya va dentro de `latest.json`; súbelo solo si quieres conservarlo junto al exe para auditar. Solo
   cuando `latest.json` aparece, los clientes empiezan a ver la versión nueva. No hace falta reiniciar Caddy ni el compose. Comprueba:
   `curl -I https://app.example.com/desktop/latest.json` (200, `Cache-Control: no-cache`) y que la URL del exe responde.
6. **Probar antes de anunciar** (opcional, sin instalar nada): `cargo test -- --ignored` en `src-tauri` ejecuta la comprobación,
   descarga y verificación de firma contra un servidor local con un exe real; ver los comentarios de la prueba
   `descarga_y_verifica_un_ejecutable_firmado_real` en `src/updater.rs` (variables `COTORRA_TEST_EXE` con la ruta del exe firmado,
   `COTORRA_TEST_SIG`, `COTORRA_TEST_VERSION` y `COTORRA_UPDATER_PUBKEY` al compilar la prueba).

Para retirar una versión mala, vuelve a publicar un `latest.json` con una versión **mayor** (el updater nunca baja de versión).

## Lista de comprobación manual

La hace el usuario con el exe portable firmado (`npm run build`); ningún agente ejecuta la app. Usa la carpeta recomendada y, para
los puntos 7 a 9, un servidor de prueba (o la web de producción) con una versión 0.1.1 de prueba publicada.

1. **Primer arranque sin instalar.** Copia `Cotorra_0.1.0_x64-portable.exe` a `%LOCALAPPDATA%\Programs\Cotorra\Cotorra.exe` y
   ábrelo con doble clic: la ventana carga la web y permite iniciar sesión sin instalar nada (en Windows 10, con WebView2
   instalado). Comprueba que los datos aparecen en `%APPDATA%\app.somoscotorra.desktop`.
2. **SmartScreen.** Con el exe recién descargado, aparece el aviso de SmartScreen y se puede continuar con «Más información >
   Ejecutar de todas formas».
3. **Instancia única con dos copias.** Con la app abierta, ejecuta de nuevo el mismo exe (y, si quieres, otra copia en otra
   carpeta): la segunda se cierra y enfoca la primera.
4. **Inicio con Windows.** Actívalo, cierra sesión y entra: arranca oculto en la bandeja. Desactívalo, repite: no arranca. Mueve el
   exe, desactiva y activa la opción y comprueba que arranca desde la ruta nueva.
5. **Bandeja y notificaciones.** Cerrar la ventana la oculta (aviso la primera vez); clic en el icono la muestra; «Silenciar micro»
   cambia el estado y el texto; «Salir» te saca de la sala y cierra. Con la ventana en segundo plano, otra persona te menciona: aparece
   «X te ha mencionado en #canal» sin el texto y un clic enfoca la ventana (la versión portable no registra acceso directo en el menú
   Inicio: comprueba que el aviso sale).
6. **Push-to-talk** con la ventana **sin foco**: activa PTT en Configuración de usuario > Escritorio, entra a una sala de voz con otra
   persona, pasa a otra aplicación y mantén el atajo: te oye solo mientras lo mantienes; el panel dice «Transmitiendo».
7. **Actualización de extremo a extremo de 0.1.0 a 0.1.1.** Con la 0.1.0 en la carpeta recomendada, publica la 0.1.1 (procedimiento
   de arriba) y arranca la app. A los ~45 s aparece el aviso «Hay una versión nueva» en la web y «Actualizar a 0.1.1 y reiniciar» en
   la bandeja. Con una llamada de voz activa, pulsa el botón: sales de la sala (el resto ve tu salida), el exe se reemplaza, la app
   se vuelve a abrir **visible** y muestra la 0.1.1 (compruébalo también si la 0.1.0 había arrancado con `--minimized`). Junto al exe
   queda `Cotorra.exe.old`, y desaparece en el arranque siguiente (a los pocos segundos). Repite desde la bandeja.
8. **Carpeta sin escritura.** Copia la 0.1.0 a una carpeta donde el usuario no pueda escribir (por ejemplo, bajo `Program Files`) y
   haz la actualización: la web muestra «No se pudo actualizar: mueve Cotorra a una carpeta con permiso de escritura…», el exe
   queda intacto (sin `.new` ni `.old`) y la actualización sigue pendiente.
9. **`latest.json` con otra firma.** Publica un `latest.json` con la firma de otra clave, o con la de otra versión: no aparece
   ningún aviso, no queda nada pendiente y el exe no se toca (la comprobación falla en silencio; el motivo va a stderr).
10. **Icono nuevo** en el archivo `.exe` (Explorador de archivos), en la ventana (barra de tareas) y en la bandeja.
11. **Push-to-talk con supresión de ruido.** Con la supresión activa (Configuración > Voz y audio), entra a una sala con otra persona y comprueba que te oye solo con el atajo pulsado y con voz limpia (sin teclado ni ventilador) en tres casos: la ventana **sin foco**, **minimizada** y **oculta en la bandeja**. Comprueba que el panel no muestra «No se pudo activar la supresión de ruido» y que el audio no se corta tras minimizar un rato (la web puede suspender el audio en segundo plano).

Comprobaciones que no dependen del portable y se conservan:

- Compartir pantalla: elige ventana y pantalla completa; prueba «Compartir con audio del sistema» (solo audio de toda la
  pantalla; el de una ventana suelta puede no estar disponible en Windows).
- Enlace externo (en un mensaje) y descarga de un adjunto: se abren en el navegador del sistema, no en la ventana (las descargas
  salen por ahí porque son una navegación al origen de MinIO).
- Notificación nativa en ráfaga: más de 20 avisos en un minuto (p. ej. «Notificar cualquier mensaje» en un canal muy activo) y
  comprueba que el resto se descarta sin romper nada.
- Con la ventana real y la CSP de producción, `invoke("plugin:updater|check")` y `invoke("install_update")` sin actualización
  pendiente: el primero se rechaza con «not allowed» y el segundo devuelve «No hay ninguna actualización lista para instalar».

## Prueba manual de Keycloak (antes del corte)

La hace **el usuario**, a mano: ningún agente ejecuta la app ni interactúa con Windows Hello. Es una puerta del corte a Keycloak
([../infra/PRODUCCION.md](../infra/PRODUCCION.md), «Transición a Keycloak y vuelta atrás»): **si la entrada sale de la ventana, no se hace el corte**,
porque el escritorio dejaría de poder iniciar sesión.

**Aviso: un portable de verdad exige HTTPS.** `npm run build` rechaza una `COTORRA_APP_URL` que no sea `https` (`src-tauri/src/origin.rs`, líneas
78-84) y exige la clave de firma, así que no puede apuntar a `http://localhost`. Por eso la prueba usa la **compilación de depuración**:
`npm run dev` abre la ventana contra la web local. Es la misma WebView2, la misma política del webview y la misma comparación de origen, pero **no es
el exe portable**. Alternativa (más trabajo): un portable de prueba firmado con una clave **desechable** (nunca la de producción) contra un entorno
con HTTPS (un dominio temporal con su propio stack, o Caddy local con un certificado propio que habría que añadir a los de confianza de Windows).

**Preparación** (stack local en modo `oidc`; detalle en [../infra/DESARROLLO-LOCAL.md](../infra/DESARROLLO-LOCAL.md)):

1. En `infra/.env`: `AUTH_MODE=oidc` y `WEBAUTHN_RP_ID=localhost`. Levanta el stack con `.\infra\levantar-local.ps1` (deja Vite en
   `http://localhost:5173`).
2. Cierra cualquier Cotorra de escritorio abierta (solo admite una instancia) y, desde `desktop/`: `npm ci` (la primera vez) y `npm run dev`.
3. Ten a mano una invitación (el servidor base de tu base local, o una que crees con otra cuenta) y un móvil con una app de autenticación.

**Pasos y qué comprobar** (anota cada uno como pasa, falla o parcial):

1. **Entrar con «Entrar».** Pulsa «Entrar» en `/login`: la pantalla de Keycloak (con el diseño de Cotorra) aparece **dentro de la ventana**; no se abre el
   navegador del sistema ni ninguna ventana nueva. Comprueba también que, al volver, la app carga con la sesión abierta.
2. **Cuenta nueva con invitación.** Cierra sesión, abre `/register` (o el enlace de invitación), crea una cuenta, y en la primera entrada de Keycloak:
   contraseña, **alta obligatoria de la app de autenticación** (el QR y «No puedo escanearlo») y **guarda los códigos de recuperación**.
3. **Cerrar sesión y entrar con la app de autenticación.** Contraseña y código de 6 dígitos.
4. **Passkeys.** En **Configuración de usuario > Seguridad**, en el escritorio, el botón «Añadir passkey» **no se muestra** (hay un aviso que dice que se
   añaden desde el navegador): comprueba que es así. Es una decisión conservadora hasta saber si WebAuthn funciona en esta ventana. Para saberlo,
   añade una passkey de Windows Hello **desde el navegador** (Edge o Chrome, `http://localhost:5173`, Seguridad > «Añadir passkey») y pasa al paso 5. Opcional,
   para probar el alta dentro de la ventana: quita **temporalmente y sin commitear** el `!desktop &&` del botón en `web/src/account/SecuritySection.tsx`
   (Vite recarga solo) y revierte el cambio al terminar.
5. **¿Una passkey creada en el navegador sirve en el escritorio?** Cierra sesión en la ventana y entra: contraseña y, como segundo factor, la passkey
   (Windows Hello). Anota si aparece el diálogo de Windows Hello, si la entrada termina, y si interviene la política de permisos del webview
   (`src-tauri/src/webview_policy.rs`, líneas 32-42: deniega todo menos el micrófono). Si falla, anota el mensaje que muestre Keycloak.
6. **Cambiar la contraseña y volver a entrar.** En Seguridad, cambia la contraseña (la app pide confirmar identidad otra vez con contraseña y segundo
   factor); cierra sesión y entra con la nueva.
7. **Anota el resultado** en el plan, tarea T-55, en `.claude/plans/008-integracion-keycloak/tasks.md`: pasa, falla o parcial, la versión de Windows
   (`winver`) y la de WebView2 (Configuración > Aplicaciones > «Microsoft Edge WebView2 Runtime»), y si la passkey del navegador sirvió en el escritorio.

**Qué decide el resultado.** Si la entrada (pasos 1 a 3 y 6) sale de la ventana o falla, no se hace el corte. Si solo fallan las passkeys (pasos 4 y 5), **no
bloquea el corte**: en el escritorio se ofrece solo la app de autenticación y quien tenga passkey la usa desde el navegador. Cambiar la política del webview, si
hiciera falta, exige publicar una versión nueva del escritorio y queda fuera de este plan salvo que lo pidas.
