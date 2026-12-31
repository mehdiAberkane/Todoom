use super::*;

// ---- Summaries for the phone ------------------------------------------------
// Plain text files in the data folder's « lecture » subfolder, readable in the
// Google Drive app. Only that folder, only .md files with a plain name.

pub(crate) const READING_DIR: &str = "lecture";

/// A summary's file name, as the UI makes it from a board's name: no path, no
/// hidden file, nothing Windows, macOS or Drive refuses.
pub(crate) fn is_reading_name(name: &str) -> bool {
    name.len() <= 160
        && name.ends_with(".md")
        && name.len() > 3
        && !name.starts_with('.')
        && !name.starts_with(' ')
        && !name.chars().any(|c| {
            c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
}

pub(crate) fn reading_path(app: &AppHandle, name: &str) -> Result<(PathBuf, PathBuf), String> {
    if !is_reading_name(name) {
        return Err(tr(
            format!("Nom de résumé refusé : {name}"),
            format!("Summary name refused: {name}"),
        ));
    }
    let root = data_root(&app.state::<AppState>())?;
    let target = root.join(READING_DIR).join(name);
    refuse_links(&root, &target)?;
    Ok((root, target))
}

/// Whether the file already holds this text. Its size first: one that differs isn't read.
pub(crate) fn holds(target: &Path, content: &str) -> bool {
    fs::metadata(target).is_ok_and(|m| m.len() == content.len() as u64)
        && fs::read(target).is_ok_and(|bytes| bytes == content.as_bytes())
}

#[tauri::command]
pub(crate) async fn list_reading(app: AppHandle) -> Result<Vec<String>, String> {
    blocking(app, |app| {
        let dir = data_root(&app.state::<AppState>())?.join(READING_DIR);
        let Ok(entries) = fs::read_dir(&dir) else {
            return Ok(Vec::new());
        };
        Ok(entries
            .flatten()
            .filter_map(|e| e.file_name().to_str().map(str::to_string))
            .filter(|n| is_reading_name(n))
            .collect())
    })
    .await
}

#[tauri::command]
pub(crate) async fn write_reading(
    app: AppHandle,
    name: String,
    content: String,
) -> Result<(), String> {
    blocking(app, move |app| {
        let (root, target) = reading_path(app, &name)?;
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        if content.len() as u64 > MAX_DATA_FILE_BYTES {
            return Err(tr(
                format!("Résumé trop gros, non écrit : {name}"),
                format!("Summary too big, not written: {name}"),
            ));
        }
        // At each start, and from each computer, the same text came again and went to Drive (TOD-315).
        if holds(&target, &content) {
            return Ok(());
        }
        remember(&app.state::<AppState>(), &root, &target, false);
        write_atomic(&target, &content)
    })
    .await
}

#[tauri::command]
pub(crate) async fn remove_reading(app: AppHandle, name: String) -> Result<(), String> {
    blocking(app, move |app| {
        let (root, target) = reading_path(app, &name)?;
        remember(&app.state::<AppState>(), &root, &target, false);
        remove_target(&target)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_summary_already_on_disk_is_recognised() {
        let dir = std::env::temp_dir().join(format!("todoom-reading-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("Todoom.md");
        let _ = fs::remove_file(&file);
        assert!(!holds(&file, "été"));
        fs::write(&file, "été").unwrap();
        assert!(holds(&file, "été"));
        assert!(!holds(&file, "ete"));
        assert!(!holds(&file, "éta"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn summary_names_hold_no_path() {
        for ok in [
            "Todoom.md",
            "0 - Aujourd'hui.md",
            "Projet- Été - 2026.md",
            "Todoom (TOD2).md",
        ] {
            assert!(is_reading_name(ok), "{ok}");
        }
        for bad in [
            "",
            ".md",
            "x.json",
            "x.txt",
            "../x.md",
            "a/b.md",
            "a\\b.md",
            ".cache.md",
            " x.md",
            "C:x.md",
            "x?.md",
            "x\n.md",
        ] {
            assert!(!is_reading_name(bad), "{bad}");
        }
    }
}
