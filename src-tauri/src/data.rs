//! The interface's commands on the data folder's files: loading them, writing or removing
//! one, atomically, never over a file that couldn't be read. paths.rs says which paths
//! are allowed, load.rs reads the folder.

use super::*;

pub(crate) fn data_root(state: &AppState) -> Result<PathBuf, String> {
    state
        .config
        .lock()
        .unwrap()
        .data_dir
        .clone()
        .map(PathBuf::from)
        .ok_or_else(|| {
            tr(
                "Aucun dossier de données configuré".into(),
                "No data folder configured".into(),
            )
        })
}

/// Writes a new file at `path`, never through a link left there: an existing
/// entry is removed first (a link itself, not where it points), then the file
/// is created only if nothing is there.
pub(crate) fn write_new(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    // A link to a folder (a junction) is removed with remove_dir, its target untouched.
    let _ = fs::remove_file(path).or_else(|_| fs::remove_dir(path));
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?
        .write_all(bytes)
}

/// Moves a conflict copy (a card's, board.json's, info.json's, settings.json's) into its
/// conflicts/ folder, never over a file there (TOD-151, TOD-227). Nothing else can be moved.
pub(crate) fn put_away(root: &Path, rel: &str) -> Result<(), String> {
    let refused = || {
        tr(
            format!("{rel} n'est pas une copie de conflit"),
            format!("{rel} is not a conflict copy"),
        )
    };
    let p: Vec<&str> = rel.split('/').collect();
    // conflictDestination of src/lib/conflicts.ts (TOD-227): a card's copy, the board's,
    // its sheet's, into the board's conflicts/; the shared settings' into conflicts/.
    let (folder, stem) = match p.as_slice() {
        [name] => ("conflicts".to_string(), copy_stem(name, &["settings"])),
        ["boards", board, "cards", name] if is_id(board) => {
            (format!("boards/{board}/conflicts"), copy_stem(name, &[]))
        }
        ["boards", board, name] if is_id(board) => (
            format!("boards/{board}/conflicts"),
            copy_stem(name, &["board", "info"]),
        ),
        _ => return Err(refused()),
    };
    let stem = stem.ok_or_else(refused)?;
    let source = resolve(root, rel)?;
    if !source.is_file() {
        return Ok(()); // already gone
    }
    let millis = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    let target = resolve(root, &format!("{folder}/{stem} {millis}.json"))?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::rename(source, target).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn put_away_conflict(app: AppHandle, path: String) -> Result<(), String> {
    blocking(app, move |app| {
        put_away(&data_root(&app.state::<AppState>())?, &path)
    })
    .await
}

#[tauri::command]
pub(crate) async fn load_all(
    app: AppHandle,
    since: Option<String>,
    took: Option<(u32, u32)>,
) -> Result<Loaded, String> {
    // Only the page knows how long the load before took there (TOD-247).
    if let Some((received, drawn)) = took {
        log::info!("page : fichiers reçus en {received} ms, relus et affichés en {drawn} ms");
    }
    blocking(app, move |app| {
        let state = app.state::<AppState>();
        let root = data_root(&state)?;
        load_files_since(
            &root,
            &state.files,
            &state.reading,
            LOAD_DEADLINE,
            read_file,
            since.as_deref(),
        )
    })
    .await
}

/// Never overwrites an existing file that isn't valid JSON: the UI lists such files
/// for the user to repair, and writing over one would destroy what is left of it.
pub(crate) fn refuse_unreadable(target: &Path, rel: &str) -> Result<(), String> {
    // Too big to have been read: never written over either.
    if fs::metadata(target).is_ok_and(|m| m.len() > MAX_DATA_FILE_BYTES) {
        return Err(tr(
            format!(
                "{rel} est trop gros (plus de 5 Mo) : il n'est ni lu ni écrasé. Vérifie-le à la main."
            ),
            format!(
                "{rel} is too big (over 5 MB): it is neither read nor overwritten. Check it by hand."
            ),
        ));
    }
    match fs::read_to_string(target) {
        // Not UTF-8 (a file saved as ANSI): what it holds can't be read, so it isn't replaced (TOD-219).
        Err(e) if e.kind() == std::io::ErrorKind::InvalidData => Err(tr(
            format!(
                "{rel} n'est pas du texte UTF-8 : il n'est pas écrasé. Réenregistre-le en UTF-8 ou supprime-le à la main."
            ),
            format!(
                "{rel} isn't UTF-8 text: it is not overwritten. Save it again as UTF-8 or delete it by hand."
            ),
        )),
        Ok(existing) if serde_json::from_str::<serde_json::Value>(&existing).is_err() => Err(tr(
            format!(
                "{rel} est illisible (JSON invalide) : il n'est pas écrasé. Répare-le ou supprime-le à la main."
            ),
            format!(
                "{rel} is unreadable (invalid JSON): it is not overwritten. Fix or delete it by hand."
            ),
        )),
        _ => Ok(()),
    }
}

/// Checks a path the UI wants to write and returns where it lives, its folder created.
pub(crate) fn prepare_write(root: &Path, rel: &str) -> Result<PathBuf, String> {
    if !allowed(rel, Access::Write) {
        return Err(tr(
            format!("Écriture refusée : {rel} n'est pas un fichier de données Todoom."),
            format!("Write refused: {rel} is not a Todoom data file."),
        ));
    }
    let target = resolve(root, rel)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    refuse_unreadable(&target, rel)?;
    Ok(target)
}

/// Writes through a temp file + rename so a half-written file never gets synced.
pub(crate) fn write_atomic(target: &Path, content: impl AsRef<[u8]>) -> Result<(), String> {
    let content = content.as_ref();
    let tmp = target.with_extension("json.tmp");
    write_new(&tmp, content).map_err(|e| e.to_string())?;
    // On disk before it takes the place of the old one. A drive that can't say so is no error.
    if let Ok(file) = fs::OpenOptions::new().write(true).open(&tmp) {
        let _ = file.sync_all();
    }
    // Drive or an antivirus holds a file for a moment: tried again before giving up on the rename.
    let renamed = (1..=3).any(|attempt| {
        fs::rename(&tmp, target).is_ok() || {
            std::thread::sleep(std::time::Duration::from_millis(40 * attempt));
            false
        }
    });
    if !renamed {
        // Some virtual drives refuse renames over existing files.
        let _ = fs::remove_file(&tmp);
        if is_link(target) {
            return Err(link_refused(&target.to_string_lossy()));
        }
        fs::write(target, content).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub(crate) fn prepare_remove(root: &Path, rel: &str) -> Result<PathBuf, String> {
    if !allowed(rel, Access::Remove) {
        return Err(tr(
            format!("Suppression refusée : {rel} n'est pas une carte ni un tableau Todoom."),
            format!("Removal refused: {rel} is not a Todoom card or board."),
        ));
    }
    resolve(root, rel)
}

/// Removes a file or a folder, never through a link: a link's target is left alone.
pub(crate) fn remove_target(target: &Path) -> Result<(), String> {
    match fs::symlink_metadata(target) {
        Err(_) => Ok(()),
        Ok(meta) if meta.file_type().is_symlink() => Err(link_refused(&target.to_string_lossy())),
        Ok(meta) if meta.is_dir() => fs::remove_dir_all(target).map_err(|e| e.to_string()),
        Ok(_) => fs::remove_file(target).map_err(|e| e.to_string()),
    }
}

/// Errors also go to the log file: the UI shows them, but only until it closes.
pub(crate) fn logged<T>(what: String, result: Result<T, String>) -> Result<T, String> {
    if let Err(e) = &result {
        log::warn!("{what} : {e}");
    }
    result
}

/// What the cache holds for `target`, or under it, is dropped once it is written
/// or removed: the next load reads it again. Its size and date alone could stay
/// the same (same length, within the time step of a virtual drive).
pub(crate) fn forget_cached(cache: &FileCache, target: &Path) {
    cache.lock().unwrap().retain(|p, _| !p.starts_with(target));
}

/// Writes a data file the interface asked for, and drops what the cache had of it.
pub(crate) fn write_data(cache: &FileCache, target: &Path, content: &str) -> Result<(), String> {
    let written = write_atomic(target, content);
    forget_cached(cache, target);
    written
}

/// Removes a data file or folder, and what the cache had of it.
pub(crate) fn remove_data(cache: &FileCache, target: &Path) -> Result<(), String> {
    let removed = remove_target(target);
    forget_cached(cache, target);
    removed
}

/// What the file holds, when `expected` is given and its updatedAt is another one
/// (an agent or another computer wrote it since): the caller merges, then writes again.
/// "" when a file with a date was expected and is gone (moved to another board, archived
/// elsewhere): writing would bring it back to life, so the caller gives up (TOD-224).
pub(crate) fn changed_since(target: &Path, expected: Option<&str>) -> Option<String> {
    let expected = expected?;
    if !expected.is_empty() && fs::symlink_metadata(target).is_err() {
        return Some(String::new());
    }
    let current = fs::read_to_string(target).ok()?;
    let value: serde_json::Value = serde_json::from_str(&current).ok()?;
    let updated_at = value
        .get("updatedAt")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    (updated_at != expected).then_some(current)
}

#[tauri::command]
pub(crate) async fn write_file(
    app: AppHandle,
    path: String,
    content: String,
    expected: Option<String>,
) -> Result<Option<String>, String> {
    let what = format!("écriture de {path}");
    let result = blocking(app, move |app| {
        if content.len() as u64 > MAX_DATA_FILE_BYTES {
            return Err(tr(
                format!("{path} dépasserait 5 Mo : pas écrit."),
                format!("{path} would be over 5 MB: not written."),
            ));
        }
        let state = app.state::<AppState>();
        let root = data_root(&state)?;
        let target = prepare_write(&root, &path)?;
        if let Some(current) = changed_since(&target, expected.as_deref()) {
            return Ok(Some(current));
        }
        remember(&state, &root, &target, false);
        write_data(&state.files, &target, &content)?;
        Ok(None)
    })
    .await;
    logged(what, result)
}

#[tauri::command]
pub(crate) async fn remove_path(
    app: AppHandle,
    path: String,
    trash: Option<TrashTag>,
) -> Result<(), String> {
    let what = format!("suppression de {path}");
    let result = blocking(app, move |app| {
        let state = app.state::<AppState>();
        let root = data_root(&state)?;
        let target = prepare_remove(&root, &path)?;
        // Deleted for good: a copy goes to this computer's local trash first, attachments
        // included, out of Drive (TOD-260). A whole board always (TOD-218), even unnamed.
        let tag = trash.or_else(|| {
            matches!(
                path.split('/').collect::<Vec<_>>().as_slice(),
                ["boards", _]
            )
            .then(|| TrashTag {
                group: String::new(),
                label: path.clone(),
            })
        });
        if let Some(tag) = tag {
            keep_in_trash(
                &root,
                &trash_dir(app)?,
                &path,
                &tag,
                &hostname(),
                SystemTime::now(),
            )
            .map_err(|e| {
                tr(
                    format!("Copie dans la corbeille locale impossible, rien n'est supprimé : {e}"),
                    format!("Couldn't copy into the local trash, nothing is deleted: {e}"),
                )
            })?;
        }
        remember(&state, &root, &target, true);
        remove_data(&state.files, &target)
    })
    .await;
    logged(what, result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_conflict_copy_of_a_card_is_put_away_and_never_listed_again() {
        let root = std::env::temp_dir().join(format!("todoom-conflicts-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("boards/b1/cards")).unwrap();
        fs::write(root.join("boards/b1/cards/c1.json"), "{}").unwrap();
        fs::write(root.join("boards/b1/cards/c1 (1).json"), "{}").unwrap();
        put_away(&root, "boards/b1/cards/c1 (1).json").unwrap();
        assert!(!root.join("boards/b1/cards/c1 (1).json").exists());
        assert_eq!(
            fs::read_dir(root.join("boards/b1/conflicts"))
                .unwrap()
                .count(),
            1
        );
        let mut listed = Vec::new();
        list(&root, &root, &mut listed);
        assert_eq!(listed.len(), 1);
        for no in [
            "boards/b1/cards/c1.json",
            "boards/b1/other (1).json",
            "settings.json",
            "notes (1).json",
            "boards/../cards/c1 (1).json",
            "boards/b1/cards/c1 (x).json",
        ] {
            assert!(put_away(&root, no).is_err(), "{no}");
        }
        assert!(root.join("boards/b1/cards/c1.json").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn conflict_copies_of_the_board_its_sheet_and_the_settings_are_put_away_too() {
        let root =
            std::env::temp_dir().join(format!("todoom-conflicts-227-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("boards/b1")).unwrap();
        for copy in [
            "boards/b1/board (1).json",
            "boards/b1/info (2).json",
            "settings (1).json",
        ] {
            fs::write(root.join(copy), "{}").unwrap();
            put_away(&root, copy).unwrap();
            assert!(!root.join(copy).exists(), "{copy}");
        }
        let names = |dir: &str| {
            let mut n: Vec<String> = fs::read_dir(root.join(dir))
                .unwrap()
                .flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .collect();
            n.sort();
            n
        };
        let board = names("boards/b1/conflicts");
        assert_eq!(board.len(), 2);
        assert!(board[0].starts_with("board (1) ") && board[1].starts_with("info (2) "));
        assert!(names("conflicts")[0].starts_with("settings (1) "));
        // Never read again: conflicts/ at the root is no data folder.
        let mut listed = Vec::new();
        list(&root, &root, &mut listed);
        assert!(
            listed.is_empty(),
            "{:?}",
            listed.iter().map(|l| &l.rel).collect::<Vec<_>>()
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn writes_and_removes_cards_and_boards_in_the_data_folder() {
        let root = std::env::temp_dir().join(format!("todoom-io-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let write = |rel: &str, content: &str| {
            prepare_write(&root, rel).and_then(|t| write_atomic(&t, content))
        };
        let remove = |rel: &str| prepare_remove(&root, rel).and_then(|t| remove_target(&t));

        // Creates the folders, then overwrites in place, leaving no temp file behind.
        write("boards/b1/cards/c1.json", r#"{"id":"c1","title":"v1"}"#).unwrap();
        write("boards/b1/cards/c1.json", r#"{"id":"c1","title":"v2"}"#).unwrap();
        write("boards/b1/board.json", r#"{"id":"b1"}"#).unwrap();
        let card = root.join("boards/b1/cards/c1.json");
        assert_eq!(
            fs::read_to_string(&card).unwrap(),
            r#"{"id":"c1","title":"v2"}"#
        );
        assert!(!root.join("boards/b1/cards/c1.json.tmp").exists());

        // Refused before touching the disk.
        assert!(write("../outside.json", "{}").is_err());
        assert!(!root.parent().unwrap().join("outside.json").exists());
        fs::write(root.join("boards/b1/cards/broken.json"), "{coupé").unwrap();
        assert!(write("boards/b1/cards/broken.json", "{}").is_err());
        assert_eq!(
            fs::read_to_string(root.join("boards/b1/cards/broken.json")).unwrap(),
            "{coupé"
        );
        assert!(remove("boards").is_err());
        assert!(remove("boards/b1/board.json").is_err());

        // A card, then a whole board; removing something already gone is fine.
        remove("boards/b1/cards/c1.json").unwrap();
        assert!(!card.exists());
        remove("boards/b1/cards/c1.json").unwrap();
        remove("boards/b1").unwrap();
        assert!(!root.join("boards/b1").exists());

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn unreadable_files_are_not_overwritten() {
        let dir = std::env::temp_dir().join(format!("todoom-refuse-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let (broken, valid, missing) = (
            dir.join("broken.json"),
            dir.join("valid.json"),
            dir.join("missing.json"),
        );
        fs::write(&broken, r#"{"id":"c1","title":"coupé par Dri"#).unwrap();
        fs::write(&valid, r#"{"id":"c2"}"#).unwrap();

        assert!(
            refuse_unreadable(&broken, "broken.json")
                .unwrap_err()
                .contains("illisible")
        );
        assert!(refuse_unreadable(&valid, "valid.json").is_ok());
        assert!(refuse_unreadable(&missing, "missing.json").is_ok());

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_file_changed_since_is_given_back_instead_of_written_over() {
        let file = std::env::temp_dir().join(format!("todoom-since-{}.json", std::process::id()));
        fs::write(&file, r#"{"updatedAt":"2"}"#).unwrap();
        assert_eq!(changed_since(&file, None), None);
        assert_eq!(changed_since(&file, Some("2")), None);
        assert_eq!(
            changed_since(&file, Some("1")).as_deref(),
            Some(r#"{"updatedAt":"2"}"#)
        );
        fs::remove_file(&file).unwrap();
        // Gone since (moved to another board, archived elsewhere): not brought back (TOD-224).
        assert_eq!(changed_since(&file, Some("1")).as_deref(), Some(""));
        // Nothing dated was expected (a file not there before): written.
        assert_eq!(changed_since(&file, Some("")), None);
        assert_eq!(changed_since(&file, None), None);
    }
}
