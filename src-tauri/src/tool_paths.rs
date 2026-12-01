//! Where a tool lives when CodeFlow cannot find it on its own — chosen by hand in Ajustes ›
//! Instalaciones (2026-11-30: a Python, a Docker or a Node installed somewhere no search reaches).
//!
//! The choice is kept in `tool-paths.json` beside the database, and it reaches every lookup the
//! same way, by a folder the lookups search first:
//!
//! - **macOS and Linux:** `bin/` beside the database holds a link named the way CodeFlow calls the
//!   tool (`python3`, `docker`) to the file that was chosen — so a `python3.12` or a `docker-cli`
//!   works too.
//! - **Windows:** links need a privilege most accounts lack, so the chosen file's own folder is
//!   searched, and the file must have the tool's name.
//!
//! That folder is put at the front of the process `PATH` at launch (main thread, before any other —
//! see `lib.rs`), and `ai::install_dirs`, `containers::cli` and the Python lookup also read it
//! directly, so a choice works at once without a restart.
//!
//! The AI CLIs are not here: they already have their own path setting (`<provider>_binary_path`),
//! which runs read, and Instalaciones writes that one for them.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::RwLock;

static CHOSEN: RwLock<Option<BTreeMap<String, String>>> = RwLock::new(None);

/// Beside the database; a folder of its own under test, so a test never touches the user's.
fn base() -> PathBuf {
    if cfg!(test) {
        std::env::temp_dir().join(format!("cf-tool-paths-{}", std::process::id()))
    } else {
        crate::paths::state_dir()
    }
}

fn file() -> PathBuf {
    base().join("tool-paths.json")
}

/// The folder of links (macOS, Linux).
pub fn shim_dir() -> PathBuf {
    base().join("bin")
}

fn read() -> BTreeMap<String, String> {
    std::fs::read_to_string(file()).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

/// Every tool chosen by hand: id → the file.
pub fn chosen() -> BTreeMap<String, String> {
    if let Ok(held) = CHOSEN.read() {
        if let Some(map) = held.as_ref() {
            return map.clone();
        }
    }
    let map = read();
    if let Ok(mut held) = CHOSEN.write() {
        *held = Some(map.clone());
    }
    map
}

pub fn chosen_for(id: &str) -> Option<String> {
    chosen().remove(id)
}

/// The folders searched before any other: the links' folder, and on Windows each chosen file's own.
pub fn dirs() -> Vec<PathBuf> {
    let map = chosen();
    if map.is_empty() {
        return Vec::new();
    }
    if cfg!(windows) {
        let mut out: Vec<PathBuf> = Vec::new();
        for path in map.values() {
            if let Some(parent) = Path::new(path).parent() {
                if !out.iter().any(|known| known == parent) {
                    out.push(parent.to_path_buf());
                }
            }
        }
        out
    } else {
        vec![shim_dir()]
    }
}

/// Puts [`dirs`] at the front of the process `PATH`. Launch only, on the main thread, before any
/// other thread exists — the same rule `shell_env::import_login_path` keeps.
pub fn adopt_into_path() {
    let extra = dirs();
    if extra.is_empty() {
        return;
    }
    let mut all = extra;
    if let Some(current) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&current) {
            if !all.contains(&dir) {
                all.push(dir);
            }
        }
    }
    if let Ok(joined) = std::env::join_paths(all) {
        if !joined.to_string_lossy().contains('\0') {
            std::env::set_var("PATH", joined);
        }
    }
}

/// Chooses `path` as where tool `id` (called `binary` by CodeFlow) lives, or forgets the choice
/// when `path` is `None`. Every problem is said in a sentence the user can act on.
pub fn set(id: &str, binary: &str, path: Option<&str>) -> Result<(), String> {
    let mut map = chosen();
    let shim = shim_dir().join(binary);
    match path.map(str::trim).filter(|p| !p.is_empty()) {
        None => {
            map.remove(id);
            if !cfg!(windows) && shim.symlink_metadata().is_ok_and(|meta| meta.file_type().is_symlink()) {
                let _ = std::fs::remove_file(&shim);
            }
        }
        Some(path) => {
            let chosen = Path::new(path);
            if !chosen.is_absolute() {
                return Err("Elige el archivo del programa, no una ruta relativa.".into());
            }
            let meta = std::fs::metadata(chosen).map_err(|_| format!("No existe {path}."))?;
            if !meta.is_file() {
                return Err(format!("{path} es una carpeta: elige el archivo del programa que hay dentro (por ejemplo, bin/{binary})."));
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if meta.permissions().mode() & 0o111 == 0 {
                    return Err(format!("{path} no es un programa que se pueda ejecutar."));
                }
                std::fs::create_dir_all(shim_dir()).map_err(|e| format!("No se pudo preparar la carpeta de CodeFlow: {e}"))?;
                if shim.symlink_metadata().is_ok() {
                    std::fs::remove_file(&shim).map_err(|e| format!("No se pudo reemplazar el enlace anterior: {e}"))?;
                }
                std::os::unix::fs::symlink(chosen, &shim).map_err(|e| format!("No se pudo enlazar {path}: {e}"))?;
            }
            #[cfg(windows)]
            {
                let stem = chosen.file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
                if stem != binary.to_lowercase() {
                    return Err(format!("CodeFlow busca un archivo llamado «{binary}» (.exe, .cmd o .bat), y este se llama «{}».", chosen.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()));
                }
            }
            map.insert(id.to_string(), path.to_string());
        }
    }
    let text = serde_json::to_string_pretty(&map).map_err(|e| e.to_string())?;
    if let Some(parent) = file().parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(file(), text).map_err(|e| format!("No se pudo guardar la elección: {e}"))?;
    if let Ok(mut held) = CHOSEN.write() {
        *held = Some(map);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A file chosen by hand is found by the name CodeFlow calls it, whatever its own name; a
    /// folder or a missing file is refused with the reason; forgetting it takes the link away.
    #[cfg(unix)]
    #[test]
    fn a_tool_chosen_by_hand_is_found_by_its_name_and_forgotten_cleanly() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("cf-toolpath-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let program = dir.join("python3.12");
        std::fs::write(&program, "#!/bin/sh\necho ok\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();

        assert!(set("python-test", "python3-test", Some(dir.to_str().unwrap())).unwrap_err().contains("carpeta"));
        assert!(set("python-test", "python3-test", Some("/nowhere/python3")).unwrap_err().contains("No existe"));

        set("python-test", "python3-test", Some(program.to_str().unwrap())).unwrap();
        let link = shim_dir().join("python3-test");
        assert_eq!(std::fs::read_link(&link).unwrap(), program);
        assert_eq!(chosen_for("python-test").as_deref(), program.to_str());
        assert!(dirs().contains(&shim_dir()));

        set("python-test", "python3-test", None).unwrap();
        assert!(link.symlink_metadata().is_err() && chosen_for("python-test").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
