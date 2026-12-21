//! Which paths of the data folder the interface may read, write or remove: the allow list
//! (its cases, shared with src/lib/dataPaths.ts, are in src/lib/allowed.cases.json), and
//! nothing out of the folder, through a link or not.

use super::*;

/// Joins a relative path to the data root, refusing anything that could escape it.
pub(crate) fn resolve(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel_path = Path::new(rel);
    if rel.is_empty()
        || rel_path
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err(tr(
            format!("Chemin invalide : {rel}"),
            format!("Invalid path: {rel}"),
        ));
    }
    let target = root.join(rel_path);
    refuse_links(root, &target)?;
    Ok(target)
}

/// A link under the data folder (symbolic link, or NTFS junction on Windows)
/// could lead out of it: no path going through one is read, written or removed.
/// The folder itself is the user's choice, and may be one. Windows cloud
/// placeholders (OneDrive, Dropbox) are reparse points too, but not links:
/// `is_symlink` only sees the name-surrogate ones (symbolic links, junctions).
pub(crate) fn refuse_links(root: &Path, target: &Path) -> Result<(), String> {
    let Ok(rel) = target.strip_prefix(root) else {
        return Err(link_refused(&target.to_string_lossy()));
    };
    let mut path = root.to_path_buf();
    for part in rel.components() {
        path.push(part);
        match fs::symlink_metadata(&path) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err(link_refused(&rel.to_string_lossy().replace('\\', "/")));
            }
            Ok(_) => {}
            // Nothing there yet: what follows doesn't exist either.
            Err(_) => break,
        }
    }
    Ok(())
}

pub(crate) fn link_refused(rel: &str) -> String {
    tr(
        format!("{rel} passe par un lien : refusé, il pourrait mener hors du dossier Todoom."),
        format!("{rel} goes through a link: refused, it could lead out of the Todoom folder."),
    )
}

pub(crate) fn is_link(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink())
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Access {
    Write,
    Remove,
}

/// The only paths the UI may write or delete, relative to the data folder: the
/// files Todoom itself produces. Anything else is refused, so the commands can't
/// be turned into "write or delete any file" even from injected script.
pub(crate) fn is_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Name of an attached file, as the UI makes it: `<id>-<cleaned name>`. Never a
/// JSON file (those are loaded as data), never hidden, no path in it.
pub(crate) fn is_attachment_name(s: &str) -> bool {
    s.len() <= 160
        && s.split_once('-')
            .is_some_and(|(id, rest)| is_id(id) && !rest.is_empty())
        && !s.starts_with('.')
        && !s.contains("..")
        && !s.to_ascii_lowercase().ends_with(".json")
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

/// An attached file: boards/<board>/attachments/<card>/<id>-<name>.
pub(crate) fn is_attachment(rel: &str) -> bool {
    matches!(rel.split('/').collect::<Vec<_>>().as_slice(),
        ["boards", board, "attachments", card, file] if is_id(board) && is_id(card) && is_attachment_name(file))
}

/// The shared background image's file, at the top of the folder (TOD-254): isBackgroundFile of dataPaths.ts.
fn is_background_file(file: &str) -> bool {
    file.strip_prefix("background-")
        .and_then(|f| f.strip_suffix(".json"))
        .is_some_and(is_id)
}

pub(crate) fn allowed(rel: &str, access: Access) -> bool {
    let id = is_id;
    let json_id = |s: &str| s.strip_suffix(".json").is_some_and(id);
    let parts: Vec<&str> = rel.split('/').collect();
    match (access, parts.as_slice()) {
        (Access::Write, ["settings.json"]) => true,
        (_, [file]) => is_background_file(file),
        (Access::Write, [".presence", file]) => json_id(file),
        (Access::Write, ["boards", board, "board.json"]) => id(board),
        // The board's project sheet (TOD-127): written by the todoom command, put back by a restore.
        (Access::Write, ["boards", board, "info.json"]) => id(board),
        (_, ["boards", board, "cards", file]) => id(board) && json_id(file),
        // One file per comment; a comment can be deleted.
        (_, ["boards", board, "comments", card, file]) => id(board) && id(card) && json_id(file),
        // History: one file per card and per computer (or tool), only ever rewritten by it.
        (Access::Write, ["boards", board, "history", card, file]) => {
            id(board) && id(card) && json_id(file)
        }
        // An attachment's description; the attached file itself goes through write_attachment.
        (Access::Write, ["boards", board, "attachments", card, file]) => {
            id(board) && id(card) && json_id(file)
        }
        (Access::Remove, ["boards", board, "attachments", card, file]) => {
            id(board) && id(card) && (json_id(file) || is_attachment_name(file))
        }
        // A card deleted for good takes its comments, history and attachments with it.
        (
            Access::Remove,
            [
                "boards",
                board,
                "comments" | "history" | "attachments",
                card,
            ],
        ) => id(board) && id(card),
        (Access::Remove, ["boards", board]) => id(board),
        // The archive kept apart (TOD-122): written back by a snapshot restore,
        // a card in it deleted for good with all that went with it.
        (Access::Write, ["boards", board, "archive", card, "card.json"]) => id(board) && id(card),
        (
            Access::Write,
            [
                "boards",
                board,
                "archive",
                card,
                "comments" | "history" | "attachments",
                file,
            ],
        ) => id(board) && id(card) && json_id(file),
        (Access::Remove, ["boards", board, "archive", card]) => id(board) && id(card),
        _ => false,
    }
}

/// The files rewritten every minute whatever happens: this app's and the other
/// computers' presence (.presence/<host>.json), the agents' status
/// (boards/<id>/agents/<host>-agent.json). Left out of the revision, or it would
/// change every minute and every load would be a full one.
pub(crate) fn is_heartbeat(rel: &str) -> bool {
    let parts: Vec<&str> = rel.split('/').collect();
    matches!(
        parts.as_slice(),
        [".presence", _] | ["boards", _, "agents", _]
    )
}

/// A folder that can hold Todoom's files: the others are not entered, whatever they
/// hold. Ids are not checked here: a board folder with a wrong name is told to the
/// user as ignored. The archive and the conflict copies put away are entered only
/// when the listing starts there (archive.rs).
pub(crate) fn is_data_dir(rel: &str) -> bool {
    matches!(
        rel.split('/').collect::<Vec<_>>().as_slice(),
        [".presence"]
            | ["boards"]
            | ["boards", _]
            | [
                "boards",
                _,
                "cards" | "agents" | "comments" | "history" | "attachments"
            ]
            | [
                "boards",
                _,
                "comments" | "history" | "attachments" | "archive",
                _
            ]
            | [
                "boards",
                _,
                "archive",
                _,
                "comments" | "history" | "attachments"
            ]
    )
}

/// A .json file Todoom knows, Google Drive's conflict copies included (« board (1).json »):
/// kindOf() of loadFolder.ts, plus the archive and the conflict copies put away.
pub(crate) fn is_data_file(rel: &str) -> bool {
    match rel.split('/').collect::<Vec<_>>().as_slice() {
        [file] => file.starts_with("settings") || is_background_file(file),
        [".presence", _] => true,
        ["boards", _, file] => file.starts_with("board") || file.starts_with("info"),
        ["boards", _, "cards" | "agents" | "conflicts", _] => true,
        [
            "boards",
            _,
            "comments" | "history" | "attachments" | "archive",
            _,
            _,
        ] => true,
        ["boards", _, "archive", _, _, _] => true,
        _ => false,
    }
}

/// « <id> (n) » for « <id> (n).json »: a Google Drive conflict copy of a card.
fn conflict_stem(name: &str) -> Option<&str> {
    let stem = name.strip_suffix(".json")?;
    let (id, number) = stem.strip_suffix(')')?.split_once(" (")?;
    (is_id(id) && (1..=4).contains(&number.len()) && number.bytes().all(|b| b.is_ascii_digit()))
        .then_some(stem)
}

/// A conflict copy's stem (« board (1) »), when its name before « (n) » is one of `stems` (any id when empty).
pub(crate) fn copy_stem<'a>(name: &'a str, stems: &[&str]) -> Option<&'a str> {
    conflict_stem(name).filter(|stem| {
        let id = stem.split_once(" (").map_or("", |(id, _)| id);
        stems.is_empty() || stems.contains(&id)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn heartbeats_are_the_presence_and_agent_files() {
        assert!(is_heartbeat(".presence/PC-Main.json"));
        assert!(is_heartbeat("boards/b1/agents/PC-Main-agent.json"));
        for not in [
            "settings.json",
            "boards/b1/board.json",
            "boards/b1/cards/c1.json",
            "boards/b1/agents.json",
            "boards/b1/history/c1/PC.json",
            ".presence/sub/x.json",
        ] {
            assert!(!is_heartbeat(not), "{not}");
        }
    }

    /// The same cases as the server and the command (src/lib/allowed.test.ts): a rule
    /// changed on one side only fails on the other (TOD-257).
    #[test]
    fn only_todoom_data_files_can_be_written_or_removed() {
        #[derive(Deserialize)]
        struct Case {
            path: String,
            may: Vec<String>,
        }
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("../../src/lib/allowed.cases.json")).unwrap();
        assert!(cases.len() > 50);
        for Case { path, may } in cases {
            let may = |what: &str| may.iter().any(|m| m == what);
            assert_eq!(allowed(&path, Access::Write), may("write"), "write {path}");
            assert_eq!(
                allowed(&path, Access::Remove),
                may("remove"),
                "remove {path}"
            );
            assert_eq!(restorable(&path), may("restore"), "restore {path}");
        }
    }

    #[test]
    fn resolve_never_leaves_the_data_folder() {
        let root = Path::new("/data");
        assert!(resolve(root, "boards/b1/board.json").is_ok());
        for trap in ["", "..", "../x.json", "boards/../../x", "/etc/passwd"] {
            assert!(resolve(root, trap).is_err(), "{trap}");
        }
        // Only an absolute path on Windows; elsewhere `allowed` rejects the backslashes.
        if cfg!(windows) {
            assert!(resolve(root, "C:\\Windows\\win.ini").is_err());
        }
    }

    /// A folder link: a junction on Windows (no rights needed), a symbolic link elsewhere.
    fn link_dir(target: &Path, link: &Path) {
        #[cfg(windows)]
        {
            let ok = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                // cmd reads « /b1 » as an option: backslashes only.
                .arg(link.to_string_lossy().replace('/', "\\"))
                .arg(target.to_string_lossy().replace('/', "\\"))
                .output()
                .unwrap();
            assert!(
                ok.status.success(),
                "mklink /J failed: {}{}",
                String::from_utf8_lossy(&ok.stdout),
                String::from_utf8_lossy(&ok.stderr)
            );
        }
        #[cfg(not(windows))]
        std::os::unix::fs::symlink(target, link).unwrap();
    }

    #[test]
    fn nothing_goes_through_a_link_out_of_the_data_folder() {
        let base = std::env::temp_dir().join(format!("todoom-links-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let root = base.join("data");
        let outside = base.join("outside");
        fs::create_dir_all(root.join("boards")).unwrap();
        fs::create_dir_all(outside.join("cards")).unwrap();
        fs::write(outside.join("board.json"), r#"{"id":"secret"}"#).unwrap();
        fs::write(outside.join("cards/c1.json"), r#"{"id":"c1"}"#).unwrap();
        link_dir(&outside, &root.join("boards/b1"));

        // Not read: the listing skips the link, a path through it is refused.
        let mut listed = Vec::new();
        list(&root, &root, &mut listed);
        assert!(
            listed.is_empty(),
            "{:?}",
            listed.iter().map(|l| &l.rel).collect::<Vec<_>>()
        );
        let err = resolve(&root, "boards/b1/board.json").unwrap_err();
        assert!(err.contains("boards/b1/board.json"), "{err}");
        // Not written, not removed, and what it points to is left alone.
        assert!(prepare_write(&root, "boards/b1/cards/c2.json").is_err());
        assert!(prepare_remove(&root, "boards/b1/cards/c1.json").is_err());
        assert!(prepare_remove(&root, "boards/b1").is_err());
        assert!(remove_target(&root.join("boards/b1")).is_err());
        assert!(outside.join("cards/c1.json").exists());
        assert!(!outside.join("cards/c2.json").exists());
        // Attachments, inbox and summaries go through the same check.
        assert!(load_attachment(&root, "boards/b1/attachments/c1/mw1-x.png").is_err());
        link_dir(&outside, &root.join("lecture"));
        assert!(refuse_links(&root, &root.join("lecture/Todoom.md")).is_err());

        // A normal folder next to it is untouched by all this.
        assert!(prepare_write(&root, "boards/b2/cards/c1.json").is_ok());

        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn a_temp_file_left_as_a_link_is_not_written_through() {
        let base = std::env::temp_dir().join(format!("todoom-tmplink-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let root = base.join("data");
        let outside = base.join("outside");
        fs::create_dir_all(root.join("boards/b1/cards")).unwrap();
        fs::create_dir_all(&outside).unwrap();
        // A folder link where the temp file goes: removed, not written into.
        link_dir(&outside, &root.join("boards/b1/cards/c1.json.tmp"));
        let target = prepare_write(&root, "boards/b1/cards/c1.json").unwrap();
        write_atomic(&target, r#"{"id":"c1"}"#).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), r#"{"id":"c1"}"#);
        assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);
        fs::remove_dir_all(&base).unwrap();
    }
}
