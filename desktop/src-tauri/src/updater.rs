//! Auto-update con el updater oficial de Tauri.
//!
//! La comprobación, la descarga y la instalación las hace solo Rust: los permisos IPC del plugin (`updater:*`) **no** están
//! en la capacidad remota, así que la web no puede consultar ni instalar nada por su cuenta. A la web solo se le avisa con el
//! evento `update-available` y se le dejan dos comandos propios (`get_pending_update` e `install_update`).
//!
//! Flujo: tras un breve retraso al arrancar y cada 6 h se pide `latest.json` (`COTORRA_APP_URL/desktop/latest.json`). Si hay una
//! versión mayor, se descarga el ejecutable y se verifica su firma con la clave pública fijada al compilar
//! (`COTORRA_UPDATER_PUBKEY`); solo entonces queda «pendiente», se avisa a la web y a la bandeja. `install_update` no acepta
//! nada que no sea esa actualización pendiente ya verificada: la instalación reemplaza el propio ejecutable portable
//! (ver `portable.rs`) y lo relanza. En desarrollo el updater está desactivado.

use std::{process::Command, sync::Mutex, time::Duration};

use serde::Serialize;
use tauri::{plugin::TauriPlugin, AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_updater::{Update, UpdaterExt};
use url::Url;

use crate::{
    portable,
    state::{lock, AppState},
    tray, MAIN_WINDOW, SHOW_ARG,
};

/// Clave pública de minisign (base64) con la que se verifica el ejecutable. Vacía en desarrollo.
const PUBKEY: &str = env!("COTORRA_UPDATER_PUBKEY");
/// `latest.json` derivado del origen de la web (lo calcula `build.rs`).
const ENDPOINT: &str = env!("COTORRA_UPDATER_ENDPOINT");
/// Solo se actualiza en compilaciones de producción y con la clave inyectada.
pub const ENABLED: bool = !cfg!(debug_assertions) && !PUBKEY.is_empty();

const FIRST_CHECK_DELAY: Duration = Duration::from_secs(45);
const CHECK_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
const CHECK_TIMEOUT: Duration = Duration::from_secs(60);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// Si la web no sale de la voz y pide la instalación en este tiempo, se instala igualmente.
const INSTALL_GRACE: Duration = Duration::from_secs(4);

/// Actualización descargada y con la firma ya verificada.
pub struct Pending {
    pub version: String,
    bytes: Vec<u8>,
}

/// Lo que ve la web de la actualización pendiente.
#[derive(Clone, Serialize)]
pub struct UpdateInfo {
    pub version: String,
}

pub fn plugin<R: Runtime>() -> TauriPlugin<R, tauri_plugin_updater::Config> {
    tauri_plugin_updater::Builder::new().pubkey(PUBKEY).build()
}

/// Pide `latest.json` y devuelve la actualización si anuncia una versión mayor que la instalada.
pub async fn fetch_update<R: Runtime>(
    app: &AppHandle<R>,
    endpoint: Url,
) -> tauri_plugin_updater::Result<Option<Update>> {
    app.updater_builder()
        .endpoints(vec![endpoint])?
        .timeout(CHECK_TIMEOUT)
        .build()?
        .check()
        .await
}

/// Descarga la actualización y verifica su firma con la clave pública fijada (falla si no coincide).
pub async fn download_verified(mut update: Update) -> tauri_plugin_updater::Result<Pending> {
    update.timeout = Some(DOWNLOAD_TIMEOUT);
    let bytes = update.download(|_, _| {}, || {}).await?;
    Ok(Pending {
        version: update.version.clone(),
        bytes,
    })
}

/// Una pasada: comprobar, descargar, verificar y avisar. Los errores se registran sin datos sensibles y no afectan a la app.
async fn check_once(app: &AppHandle) {
    let Ok(endpoint) = Url::parse(ENDPOINT) else {
        return;
    };
    let update = match fetch_update(app, endpoint).await {
        Ok(Some(update)) => update,
        Ok(None) => return,
        Err(error) => return log_failure("comprobar", &error),
    };
    let state = app.state::<AppState>();
    if lock(&state.pending_update)
        .as_ref()
        .is_some_and(|p| p.version == update.version)
    {
        return;
    }
    let pending = match download_verified(update).await {
        Ok(pending) => pending,
        Err(error) => return log_failure("descargar", &error),
    };
    let version = pending.version.clone();
    *lock(&state.pending_update) = Some(pending);
    tray::show_update(app, &version);
    let _ = app.emit_to(MAIN_WINDOW, "update-available", UpdateInfo { version });
}

/// Solo el motivo: nunca la respuesta del servidor ni rutas locales.
fn log_failure(step: &str, error: &tauri_plugin_updater::Error) {
    eprintln!("[updater] no se pudo {step} la actualización: {error}");
}

/// Hilo propio (no hay más trabajo que dormir): primera comprobación tras un retraso y luego cada 6 h.
pub fn spawn_checker(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_CHECK_DELAY);
        loop {
            tauri::async_runtime::block_on(check_once(&app));
            std::thread::sleep(CHECK_INTERVAL);
        }
    });
}

pub fn pending_info(app: &AppHandle) -> Option<UpdateInfo> {
    lock(&app.state::<AppState>().pending_update)
        .as_ref()
        .map(|p| UpdateInfo {
            version: p.version.clone(),
        })
}

/// Saca la actualización pendiente. Sin ninguna lista (ni descargada ni verificada), no hay nada que instalar.
pub fn take_pending<T>(slot: &Mutex<Option<T>>) -> Result<T, String> {
    lock(slot)
        .take()
        .ok_or_else(|| "No hay ninguna actualización lista para instalar.".to_string())
}

/// Lo que ve la web si el reemplazo falla (el motivo técnico solo va al log).
const INSTALL_FAILED: &str = r"No se pudo actualizar: mueve Cotorra a una carpeta con permiso de escritura (por ejemplo, %LOCALAPPDATA%\Programs\Cotorra) o descarga la versión nueva desde la web.";

/// Instala la actualización pendiente: reemplaza el propio ejecutable y lo relanza (la aplicación termina aquí).
/// Si algo falla, el ejecutable queda como estaba y la actualización sigue pendiente.
pub fn install_now(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let pending = take_pending(&state.pending_update)?;
    // Antes de tocar nada: la ruta del ejecutable en marcha.
    let target = match std::env::current_exe() {
        Ok(target) => target,
        Err(error) => {
            eprintln!("[updater] no se pudo localizar el ejecutable: {error}");
            *lock(&state.pending_update) = Some(pending);
            return Err(INSTALL_FAILED.to_string());
        }
    };
    if let Err(error) = portable::replace_executable(&target, &pending.bytes) {
        // Solo el motivo: nunca la ruta.
        eprintln!(
            "[updater] no se pudo reemplazar el ejecutable: {:?}",
            error.kind()
        );
        // Se conserva para poder reintentar.
        *lock(&state.pending_update) = Some(pending);
        return Err(INSTALL_FAILED.to_string());
    }
    // Suelta el mutex de instancia única antes de lanzar el nuevo: si no, el nuevo se tomaría por una segunda copia.
    app.cleanup_before_exit();
    // `--show`: la actualización la pide el usuario, así que vuelve visible aunque esta ejecución arrancara con `--minimized`.
    if let Err(error) = Command::new(&target).arg(SHOW_ARG).spawn() {
        eprintln!(
            "[updater] no se pudo relanzar la aplicación: {:?}",
            error.kind()
        );
    }
    std::process::exit(0);
}

/// «Actualizar y reiniciar» de la bandeja: la web sale de la sala con limpieza y llama a `install_update`; si no hay web
/// escuchando o no responde a tiempo, se instala igualmente.
pub fn request_install(app: &AppHandle) {
    let state = app.state::<AppState>();
    let web_listening = state.bridge_ready.load(std::sync::atomic::Ordering::SeqCst)
        && app
            .emit_to(MAIN_WINDOW, "install-update-requested", ())
            .is_ok();
    let handle = app.clone();
    std::thread::spawn(move || {
        if web_listening {
            std::thread::sleep(INSTALL_GRACE);
        }
        // Si la web ya la instaló, ya no hay pendiente y esto no hace nada.
        let _ = install_now(&handle);
    });
}

#[cfg(test)]
mod tests {
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };

    use super::*;

    #[test]
    fn solo_se_instala_lo_pendiente_y_una_vez() {
        let slot: Mutex<Option<u8>> = Mutex::new(None);
        assert!(take_pending(&slot).is_err());
        *lock(&slot) = Some(7);
        assert_eq!(take_pending(&slot), Ok(7));
        // Ya se consumió: una segunda petición de la web no instala nada.
        assert!(take_pending(&slot).is_err());
    }

    /// Servidor HTTP mínimo que responde siempre con `body` (JSON) y devuelve la URL del `latest.json`.
    fn serve(body: String) -> Url {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { return };
                let mut buffer = [0u8; 2048];
                let _ = stream.read(&mut buffer);
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes());
            }
        });
        Url::parse(&format!("http://127.0.0.1:{port}/desktop/latest.json")).unwrap()
    }

    fn manifest(version: &str) -> String {
        let platform = format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH);
        serde_json::json!({
            "version": version,
            "notes": "Prueba",
            "pub_date": "2026-01-01T00:00:00Z",
            "platforms": { platform: { "signature": "ZmlybWE=", "url": "http://127.0.0.1:1/somoscotorra.exe" } }
        })
        .to_string()
    }

    fn mock_app() -> tauri::App<tauri::test::MockRuntime> {
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context
            .config_mut()
            .plugins
            .0
            .insert("updater".into(), serde_json::json!({ "pubkey": "" }));
        tauri::test::mock_builder()
            .plugin(plugin())
            .build(context)
            .unwrap()
    }

    #[test]
    fn detecta_una_version_mayor_y_ignora_la_igual_o_menor() {
        let app = mock_app();
        let handle = app.handle().clone();
        let current = handle.package_info().version.to_string();

        let newer = serve(manifest("999.0.0"));
        let found = tauri::async_runtime::block_on(fetch_update(&handle, newer)).unwrap();
        let update = found.expect("debería haber una actualización");
        assert_eq!(update.version, "999.0.0");
        assert_eq!(update.current_version, current);

        for version in [current.as_str(), "0.0.1"] {
            let same = serve(manifest(version));
            let found = tauri::async_runtime::block_on(fetch_update(&handle, same)).unwrap();
            assert!(found.is_none(), "{version} no es una actualización");
        }
    }

    #[test]
    fn una_firma_que_no_corresponde_a_la_clave_se_rechaza_al_descargar() {
        let app = mock_app();
        let handle = app.handle().clone();
        let url = serve(manifest("999.0.0"));
        let update = tauri::async_runtime::block_on(fetch_update(&handle, url))
            .unwrap()
            .unwrap();
        // El ejecutable del manifiesto de prueba no existe (puerto 1) y, aunque existiera, su firma es basura:
        // nunca llega a haber un «pendiente».
        assert!(tauri::async_runtime::block_on(download_verified(update)).is_err());
    }

    /// Sirve `bytes` en cualquier ruta y devuelve la URL.
    fn serve_file(bytes: Vec<u8>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!(
            "http://127.0.0.1:{}/somoscotorra.exe",
            listener.local_addr().unwrap().port()
        );
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { return };
                let mut buffer = [0u8; 2048];
                let _ = stream.read(&mut buffer);
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    bytes.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&bytes);
            }
        });
        url
    }

    /// Prueba de extremo a extremo con un ejecutable real firmado, servido por un servidor local. No instala nada.
    /// Variables: `COTORRA_TEST_EXE` (ruta del `.exe`), `COTORRA_TEST_SIG` (ruta del `.sig`), `COTORRA_TEST_VERSION`
    /// (la versión de ese ejecutable) y, **al compilar la prueba**, `COTORRA_UPDATER_PUBKEY`
    /// (la clave pública de la privada que lo firmó). Se ejecuta con `cargo test -- --ignored`.
    #[test]
    #[ignore = "necesita un ejecutable firmado real (ver desktop/README.md)"]
    fn descarga_y_verifica_un_ejecutable_firmado_real() {
        let var = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("falta {name}"));
        let exe = std::fs::read(var("COTORRA_TEST_EXE")).unwrap();
        let signature = std::fs::read_to_string(var("COTORRA_TEST_SIG")).unwrap();
        let version = var("COTORRA_TEST_VERSION");
        let platform = format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH);
        let check = |announced: &str, bytes: Vec<u8>| {
            let body = serde_json::json!({
                "version": announced,
                "platforms": { &platform: { "signature": signature.trim(), "url": serve_file(bytes) } }
            })
            .to_string();
            let mut context = tauri::test::mock_context(tauri::test::noop_assets());
            // La app simulada es más vieja que cualquier release real.
            context.package_info_mut().version = "0.0.1".parse().unwrap();
            context.config_mut().plugins.0.insert(
                "updater".into(),
                serde_json::json!({ "pubkey": "", "requireSignedVersion": true }),
            );
            let app = tauri::test::mock_builder()
                .plugin(plugin())
                .build(context)
                .unwrap();
            let handle = app.handle().clone();
            let update = tauri::async_runtime::block_on(fetch_update(&handle, serve(body)))
                .unwrap()
                .expect("la versión anunciada debería ser mayor");
            tauri::async_runtime::block_on(download_verified(update))
        };
        // Correcto: firma válida y versión firmada igual a la anunciada.
        let pending = check(&version, exe.clone()).expect("debería verificarse");
        assert_eq!(pending.version, version);
        assert_eq!(pending.bytes, exe);
        // Un manifiesto manipulado que anuncia otra versión con la firma de este ejecutable se rechaza (downgrade).
        assert!(check("999.0.0", exe.clone()).is_err());
        // Un ejecutable alterado se rechaza.
        let mut tampered = exe;
        tampered[0] ^= 0xFF;
        assert!(check(&version, tampered).is_err());
    }
}
