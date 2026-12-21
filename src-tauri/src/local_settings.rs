use super::*;

// ---- This computer's settings ----------------------------------------------
// The settings changed on this computer only (TOD-121), over the shared
// settings.json of the data folder: one JSON object of the keys changed here,
// kept outside the synced folder, next to the snapshots. The todoom command
// finds it at the same place. Its content is checked by the UI (validate.ts).

pub(crate) fn local_settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("settings.json"))
}

fn too_big() -> String {
    tr(
        "Les réglages de ce PC font plus de 5 Mo : ils ne sont ni lus ni écrits.".into(),
        "This computer's settings are over 5 MB: they are neither read nor written.".into(),
    )
}

/// The file as it is, or None when this computer has none (it follows the shared settings).
pub(crate) fn read_local_settings(path: &Path) -> Result<Option<String>, String> {
    match fs::metadata(path) {
        Err(_) => Ok(None),
        Ok(meta) if meta.len() > MAX_DATA_FILE_BYTES => Err(too_big()),
        Ok(_) => fs::read_to_string(path)
            .map(Some)
            .map_err(|e| e.to_string()),
    }
}

/// Writes the file whole, through a temp file; only a JSON object of at most MAX_DATA_FILE_BYTES.
pub(crate) fn write_local_settings(path: &Path, content: &str) -> Result<(), String> {
    if content.len() as u64 > MAX_DATA_FILE_BYTES {
        return Err(too_big());
    }
    match serde_json::from_str::<serde_json::Value>(content) {
        Ok(serde_json::Value::Object(_)) => write_atomic(path, content),
        _ => Err(tr(
            "Les réglages de ce PC doivent être un objet JSON.".into(),
            "This computer's settings must be a JSON object.".into(),
        )),
    }
}

#[tauri::command]
pub(crate) async fn local_settings(app: AppHandle) -> Result<Option<String>, String> {
    blocking(app, |app| read_local_settings(&local_settings_path(app)?)).await
}

#[tauri::command]
pub(crate) async fn save_local_settings(app: AppHandle, content: String) -> Result<(), String> {
    let result = blocking(app, move |app| {
        write_local_settings(&local_settings_path(app)?, &content)
    })
    .await;
    logged("réglages de ce PC".into(), result)
}

// ---- Cards approved for the Python agent (TOD-261) --------------------------
// The agent takes only the cards approved on this computer, by the fingerprint of
// their title, description and board context: a file next to this computer's
// settings, out of the synced folder, so no writer of the folder can approve a
// card. The todoom command and the agent find it at the same place.

pub(crate) fn agent_approvals_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(local_settings_path(app)?.with_file_name("agent-approvals.json"))
}

#[tauri::command]
pub(crate) async fn agent_approvals(app: AppHandle) -> Result<Option<String>, String> {
    blocking(app, |app| read_local_settings(&agent_approvals_path(app)?)).await
}

#[tauri::command]
pub(crate) async fn save_agent_approvals(app: AppHandle, content: String) -> Result<(), String> {
    let result = blocking(app, move |app| {
        write_local_settings(&agent_approvals_path(app)?, &content)
    })
    .await;
    logged("approbations de l'agent".into(), result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("todoom-local-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_computer_without_its_own_settings_reads_none() {
        let dir = temp("none");
        assert_eq!(read_local_settings(&dir.join("settings.json")), Ok(None));
    }

    #[test]
    fn writes_and_reads_back_a_json_object_only() {
        let path = temp("write").join("settings.json");
        write_local_settings(&path, r#"{"theme":"light"}"#).unwrap();
        assert_eq!(
            read_local_settings(&path).unwrap().as_deref(),
            Some(r#"{"theme":"light"}"#)
        );
        for wrong in ["[1]", "\"x\"", "{not json"] {
            assert!(write_local_settings(&path, wrong).is_err(), "{wrong}");
        }
        // Refused writes leave the file as it was.
        assert_eq!(
            read_local_settings(&path).unwrap().as_deref(),
            Some(r#"{"theme":"light"}"#)
        );
    }

    #[test]
    fn a_file_too_big_is_neither_read_nor_written() {
        let path = temp("big").join("settings.json");
        let big = format!(
            r#"{{"background":"{}"}}"#,
            "a".repeat(MAX_DATA_FILE_BYTES as usize)
        );
        assert!(write_local_settings(&path, &big).is_err());
        fs::File::create(&path)
            .unwrap()
            .set_len(MAX_DATA_FILE_BYTES + 1)
            .unwrap();
        assert!(read_local_settings(&path).is_err());
    }
}
