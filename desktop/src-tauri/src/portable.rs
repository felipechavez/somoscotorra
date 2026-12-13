//! Reemplazo del propio ejecutable en la versión portable (sin instalador).
//!
//! Son funciones puras sobre rutas: no conocen Tauri ni el updater, y los bytes que reciben ya los verificó
//! `Update::download` (firma minisign y versión firmada). Windows permite renombrar un ejecutable en uso, así que el
//! proceso en marcha puede apartarse a `<exe>.old` y dejar el nuevo en su sitio; el `.old` se borra en un arranque posterior.
//!
//! Orden de `replace_executable`, pensado para que el exe nunca falte:
//! 1. se escribe `<exe>.new` completo y sincronizado; si falla, se borra y no se toca nada;
//! 2. se borra un `<exe>.old` previo, si lo hay; si falla, se borra `.new` y no se toca el exe;
//! 3. se renombra `<exe>` a `<exe>.old`; si falla, se borra `.new`;
//! 4. se renombra `<exe>.new` a `<exe>`; si falla, se deshace el paso 3 y se borra `.new`.

use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
};

/// `<target><sufijo>` en la misma carpeta (se añade al nombre completo: `Cotorra.exe` pasa a `Cotorra.exe.old`).
fn with_suffix(target: &Path, suffix: &str) -> PathBuf {
    let mut name = target.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

fn write_new(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

/// Sustituye `target` por `bytes` dejando el anterior en `<target>.old`. Ver el orden y las ramas de error en el módulo.
pub fn replace_executable(target: &Path, bytes: &[u8]) -> io::Result<()> {
    replace_with(target, bytes, |from, to| fs::rename(from, to))
}

/// Igual que `replace_executable`, con el renombrado inyectable para poder probar el fallo del paso final.
fn replace_with(
    target: &Path,
    bytes: &[u8],
    rename: impl Fn(&Path, &Path) -> io::Result<()>,
) -> io::Result<()> {
    let new = with_suffix(target, ".new");
    let old = with_suffix(target, ".old");

    // Un `.new` huérfano de un intento que murió a medias se descarta (mejor esfuerzo) para que `create_new` no falle siempre.
    let _ = fs::remove_file(&new);
    if let Err(error) = write_new(&new, bytes) {
        let _ = fs::remove_file(&new);
        return Err(error);
    }
    if old.exists() {
        if let Err(error) = fs::remove_file(&old) {
            let _ = fs::remove_file(&new);
            return Err(error);
        }
    }
    if let Err(error) = rename(target, &old) {
        let _ = fs::remove_file(&new);
        return Err(error);
    }
    if let Err(error) = rename(&new, target) {
        // Deshacer el paso 3: el exe original vuelve a su sitio.
        let _ = rename(&old, target);
        let _ = fs::remove_file(&new);
        return Err(error);
    }
    Ok(())
}

/// Borra `<target>.old` de una actualización anterior. Mejor esfuerzo: un fallo (o que no exista) no afecta a la app.
pub fn cleanup_previous(target: &Path) {
    let _ = fs::remove_file(with_suffix(target, ".old"));
}

#[cfg(test)]
mod tests {
    use std::{
        cell::Cell,
        sync::atomic::{AtomicUsize, Ordering},
    };

    use super::*;

    /// Carpeta temporal propia de cada prueba (prefijo `somoscotorra-desktop-test-portable-`); se borra al soltarla.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let dir = std::env::temp_dir().join(format!(
                "somoscotorra-desktop-test-portable-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::SeqCst)
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn exe(&self, content: &[u8]) -> PathBuf {
            let path = self.0.join("Cotorra.exe");
            fs::write(&path, content).unwrap();
            path
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn con_exito_el_exe_queda_nuevo_y_el_anterior_en_old() {
        let dir = TempDir::new();
        let exe = dir.exe(b"version anterior");
        replace_executable(&exe, b"version nueva").unwrap();
        assert_eq!(fs::read(&exe).unwrap(), b"version nueva");
        assert_eq!(
            fs::read(with_suffix(&exe, ".old")).unwrap(),
            b"version anterior"
        );
        assert!(!with_suffix(&exe, ".new").exists());
    }

    #[test]
    fn el_contenido_nuevo_queda_exacto_byte_a_byte() {
        let dir = TempDir::new();
        let exe = dir.exe(b"x");
        let bytes: Vec<u8> = (0..=255u8).cycle().take(300_000).collect();
        replace_executable(&exe, &bytes).unwrap();
        assert_eq!(fs::read(&exe).unwrap(), bytes);
    }

    #[test]
    fn unos_bytes_vacios_dejan_un_exe_vacio_sin_fallar() {
        let dir = TempDir::new();
        let exe = dir.exe(b"anterior");
        replace_executable(&exe, b"").unwrap();
        assert_eq!(fs::read(&exe).unwrap(), b"");
        assert_eq!(fs::read(with_suffix(&exe, ".old")).unwrap(), b"anterior");
    }

    #[test]
    fn un_old_previo_se_sustituye() {
        let dir = TempDir::new();
        let exe = dir.exe(b"actual");
        fs::write(with_suffix(&exe, ".old"), b"muy antigua").unwrap();
        replace_executable(&exe, b"nueva").unwrap();
        assert_eq!(fs::read(&exe).unwrap(), b"nueva");
        assert_eq!(fs::read(with_suffix(&exe, ".old")).unwrap(), b"actual");
    }

    #[test]
    fn un_new_huerfano_de_un_intento_anterior_no_bloquea() {
        let dir = TempDir::new();
        let exe = dir.exe(b"actual");
        fs::write(with_suffix(&exe, ".new"), b"a medias").unwrap();
        replace_executable(&exe, b"nueva").unwrap();
        assert_eq!(fs::read(&exe).unwrap(), b"nueva");
        assert!(!with_suffix(&exe, ".new").exists());
    }

    #[test]
    fn si_no_se_puede_crear_new_no_se_toca_nada() {
        let dir = TempDir::new();
        // La carpeta del exe no existe: `<exe>.new` no se puede crear.
        let exe = dir.0.join("no-existe").join("Cotorra.exe");
        assert!(replace_executable(&exe, b"nueva").is_err());
        assert!(!dir.0.join("no-existe").exists());
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 0);
    }

    #[test]
    fn si_new_no_se_puede_crear_porque_es_una_carpeta_el_exe_queda_intacto() {
        let dir = TempDir::new();
        let exe = dir.exe(b"actual");
        // Un directorio con el nombre de `.new` ni se puede borrar como archivo ni abrir con `create_new`.
        let new = with_suffix(&exe, ".new");
        fs::create_dir(&new).unwrap();
        assert!(replace_executable(&exe, b"nueva").is_err());
        assert_eq!(fs::read(&exe).unwrap(), b"actual");
        assert!(!with_suffix(&exe, ".old").exists());
        assert!(new.is_dir());
    }

    #[test]
    fn si_no_se_puede_borrar_el_old_previo_el_exe_queda_intacto_y_sin_new() {
        let dir = TempDir::new();
        let exe = dir.exe(b"actual");
        // Un `.old` que es una carpeta no vacía no se puede borrar como archivo.
        let old = with_suffix(&exe, ".old");
        fs::create_dir(&old).unwrap();
        fs::write(old.join("dentro"), b"x").unwrap();
        assert!(replace_executable(&exe, b"nueva").is_err());
        assert_eq!(fs::read(&exe).unwrap(), b"actual");
        assert!(!with_suffix(&exe, ".new").exists());
        assert!(old.is_dir());
    }

    #[test]
    fn si_falla_apartar_el_exe_no_queda_new() {
        let dir = TempDir::new();
        // El exe no existe: el renombrado a `.old` falla.
        let exe = dir.0.join("Cotorra.exe");
        assert!(replace_executable(&exe, b"nueva").is_err());
        assert!(!exe.exists());
        assert!(!with_suffix(&exe, ".new").exists());
        assert!(!with_suffix(&exe, ".old").exists());
    }

    #[test]
    fn si_falla_el_renombrado_final_se_restaura_el_original() {
        let dir = TempDir::new();
        let exe = dir.exe(b"original");
        let calls = Cell::new(0);
        let result = replace_with(&exe, b"nueva", |from, to| {
            calls.set(calls.get() + 1);
            // Llamada 1: exe a .old. Llamada 2: .new a exe (falla). Llamada 3: la vuelta atrás.
            if calls.get() == 2 {
                Err(io::Error::from(io::ErrorKind::PermissionDenied))
            } else {
                fs::rename(from, to)
            }
        });
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(calls.get(), 3);
        assert_eq!(fs::read(&exe).unwrap(), b"original");
        assert!(!with_suffix(&exe, ".new").exists());
        assert!(!with_suffix(&exe, ".old").exists());
    }

    #[test]
    fn cleanup_previous_borra_el_old_y_no_falla_si_no_existe() {
        let dir = TempDir::new();
        let exe = dir.exe(b"actual");
        // Sin `.old`: no pasa nada.
        cleanup_previous(&exe);
        fs::write(with_suffix(&exe, ".old"), b"anterior").unwrap();
        cleanup_previous(&exe);
        assert!(!with_suffix(&exe, ".old").exists());
        assert_eq!(fs::read(&exe).unwrap(), b"actual");
        // Tampoco falla si la carpeta ni existe.
        cleanup_previous(&dir.0.join("no-existe").join("Cotorra.exe"));
    }
}
