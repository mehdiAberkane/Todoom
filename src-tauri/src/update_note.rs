use super::*;

// ---- An update that was not installed --------------------------------------
// On Windows the app closes as soon as the installer is started: nobody is left to
// see it fail, and the app then opens in the old version without a word (TOD-198).
// So the version about to be installed is noted on this computer, outside the synced
// folder, and compared with the running one at the next start (missedUpdate.ts).
// A file rather than the page's localStorage: it is on the disk before the app closes.

fn update_note_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("update.txt"))
}

/// « 1.2.3 », the only form Todoom's releases have: it ends up in a link.
fn is_version(text: &str) -> bool {
    let parts: Vec<&str> = text.split('.').collect();
    parts.len() == 3
        && parts
            .iter()
            .all(|p| (1..=6).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()))
}

/// The version noted, or None: nothing noted, or a file that is not one of ours.
fn read_note(path: &Path) -> Option<String> {
    if fs::metadata(path).ok()?.len() > 64 {
        return None;
    }
    let text = fs::read_to_string(path).ok()?;
    let version = text.trim();
    is_version(version).then(|| version.to_string())
}

/// Notes a version, or forgets the one noted.
fn write_note(path: &Path, version: Option<&str>) -> Result<(), String> {
    match version {
        Some(v) if is_version(v) => write_atomic(path, v),
        Some(v) => Err(format!("{v:?} ?")),
        None => match fs::remove_file(path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        },
    }
}

#[tauri::command]
pub(crate) async fn update_note(app: AppHandle) -> Result<Option<String>, String> {
    blocking(app, |app| Ok(read_note(&update_note_path(app)?))).await
}

#[tauri::command]
pub(crate) async fn save_update_note(
    app: AppHandle,
    version: Option<String>,
) -> Result<(), String> {
    blocking(app, move |app| {
        write_note(&update_note_path(app)?, version.as_deref())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_version_is_noted_then_forgotten() {
        let dir = std::env::temp_dir().join(format!("todoom-update-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("update.txt");
        assert_eq!(read_note(&path), None);
        write_note(&path, Some("0.31.1")).unwrap();
        assert_eq!(read_note(&path).as_deref(), Some("0.31.1"));
        // Only a version: refused, and what was noted stays.
        for wrong in ["", "0.31", "0.31.1/../x", "v0.31.1", "0..1", "0.31.1234567"] {
            assert!(write_note(&path, Some(wrong)).is_err(), "{wrong}");
        }
        assert_eq!(read_note(&path).as_deref(), Some("0.31.1"));
        write_note(&path, None).unwrap();
        write_note(&path, None).unwrap();
        assert_eq!(read_note(&path), None);
        // Changed by hand: ignored.
        fs::write(&path, "javascript:alert(1)").unwrap();
        assert_eq!(read_note(&path), None);
        fs::remove_dir_all(&dir).unwrap();
    }
}
