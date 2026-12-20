use super::*;

// ---- The archive kept apart (TOD-122) --------------------------------------
// A card archived for a while leaves the folder read at every change: it goes,
// with its comments, history and attachments, to boards/<board>/archive/<card>/
// (card.json, comments/, history/, attachments/). The load and the watcher skip
// that folder; it is read only when asked (the « Archives » window, a search, a
// restore). Moves go file by file, the card itself last on the way out and
// last on the way back, so an interrupted move is finished by doing it again.

/// The folders that follow a card, live under boards/<board>/<kind>/<card>/.
const FOLLOWERS: [&str; 3] = ["comments", "history", "attachments"];

/// Whether a path of the data folder lies in a board's archive: never part of a load, nor watched.
pub(crate) fn in_archive(root: &Path, path: &Path) -> bool {
    path.strip_prefix(root).is_ok_and(|rel| {
        let parts: Vec<_> = rel.components().collect();
        parts.len() >= 3 && parts[0].as_os_str() == "boards" && parts[2].as_os_str() == "archive"
    })
}

fn invalid(what: &str) -> String {
    tr(
        format!("Identifiant invalide : {what}"),
        format!("Invalid id: {what}"),
    )
}

/// Moves one file, never through a link; a file already at `to` is replaced.
fn move_file(from: &Path, to: &Path) -> Result<(), String> {
    if is_link(from) || is_link(to) {
        return Err(link_refused(&from.to_string_lossy()));
    }
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    // Some virtual drives refuse renames over a file, or across folders: copy, then remove.
    let _ = fs::remove_file(to);
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    fs::copy(from, to).map_err(|e| e.to_string())?;
    fs::remove_file(from).map_err(|e| e.to_string())
}

/// Moves the files of one folder into another (made if needed), then removes it once empty.
fn move_files(from: &Path, to: &Path) -> Result<(), String> {
    let Ok(meta) = fs::symlink_metadata(from) else {
        return Ok(()); // nothing to move
    };
    if meta.file_type().is_symlink() {
        return Err(link_refused(&from.to_string_lossy()));
    }
    if !meta.is_dir() {
        return Ok(());
    }
    let entries: Vec<_> = fs::read_dir(from)
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();
    if !entries.is_empty() {
        fs::create_dir_all(to).map_err(|e| e.to_string())?;
    }
    for entry in entries {
        // Only plain files follow a card; a link or a folder found there stays where it is.
        if entry.file_type().is_ok_and(|t| t.is_file()) {
            move_file(&entry.path(), &to.join(entry.file_name()))?;
        }
    }
    let _ = fs::remove_dir(from);
    Ok(())
}

/// Whether a card file says the card is archived (a date in archivedAt), for the right id.
fn is_archived_card(path: &Path, card: &str) -> Result<bool, String> {
    if fs::metadata(path).is_ok_and(|m| m.len() > MAX_DATA_FILE_BYTES) {
        return Ok(false);
    }
    let text = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let value: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
    Ok(value.get("id").and_then(|v| v.as_str()) == Some(card)
        && value
            .get("archivedAt")
            .and_then(|v| v.as_str())
            .is_some_and(|s| !s.is_empty()))
}

/// The paths a move touches: the live card file, its followers, and its archive folder.
pub(crate) struct CardPlaces {
    pub(crate) live: PathBuf,
    pub(crate) followers: Vec<(PathBuf, PathBuf)>,
    pub(crate) cold: PathBuf,
}

pub(crate) fn card_places(root: &Path, board: &str, card: &str) -> Result<CardPlaces, String> {
    if !is_id(board) {
        return Err(invalid(board));
    }
    if !is_id(card) {
        return Err(invalid(card));
    }
    let cold = resolve(root, &format!("boards/{board}/archive/{card}"))?;
    let mut followers = Vec::new();
    for kind in FOLLOWERS {
        let live = resolve(root, &format!("boards/{board}/{kind}/{card}"))?;
        let away = resolve(root, &format!("boards/{board}/archive/{card}/{kind}"))?;
        followers.push((live, away));
    }
    Ok(CardPlaces {
        live: resolve(root, &format!("boards/{board}/cards/{card}.json"))?,
        followers,
        cold,
    })
}

/// Puts an archived card in its board's archive, or brings it back (`back`).
/// Done again, it finishes what an interruption left; done twice, it changes nothing.
pub(crate) fn move_card(root: &Path, board: &str, card: &str, back: bool) -> Result<(), String> {
    let p = card_places(root, board, card)?;
    let cold_card = p.cold.join("card.json");
    if back {
        for (live, away) in &p.followers {
            move_files(away, live)?;
        }
        if cold_card.exists() {
            if p.live.exists() {
                // The card is on the board already (written back meanwhile): that copy wins.
                fs::remove_file(&cold_card).map_err(|e| e.to_string())?;
            } else {
                fs::create_dir_all(p.live.parent().unwrap()).map_err(|e| e.to_string())?;
                move_file(&cold_card, &p.live)?;
            }
        }
        let _ = fs::remove_dir(&p.cold);
        return Ok(());
    }
    if !p.live.exists() {
        // Already in the archive: nothing left to do.
        return if cold_card.exists() {
            Ok(())
        } else {
            Err(tr(
                format!("Carte {card} introuvable"),
                format!("Card {card} not found"),
            ))
        };
    }
    if !is_archived_card(&p.live, card)? {
        return Err(tr(
            format!("La carte {card} n'est pas archivée : elle reste sur le tableau."),
            format!("Card {card} is not archived: it stays on the board."),
        ));
    }
    for (live, away) in &p.followers {
        move_files(live, away)?;
    }
    fs::create_dir_all(&p.cold).map_err(|e| e.to_string())?;
    move_file(&p.live, &cold_card)
}

/// The JSON files of the archive, of one board or of all: cards, comments, history, attachment descriptions.
/// Moves a card to another board (TOD-223) by renaming its files, as the archive does:
/// the card is written in `to` first (cut short, it is on both boards, never on none),
/// then its comments, history and attachments are moved, whatever they hold now (one
/// added by an agent meanwhile included), then the old card file goes. The card of
/// `from` must still have the `expected` updatedAt: changed meanwhile, it is given back
/// and nothing moves. Done again, it finishes what an interruption left.
pub(crate) fn move_to_board(
    root: &Path,
    from: &str,
    to: &str,
    card: &str,
    content: &str,
    expected: &str,
) -> Result<Option<String>, String> {
    let src = card_places(root, from, card)?;
    let dst = card_places(root, to, card)?;
    if from == to {
        return Err(invalid(to));
    }
    let value: serde_json::Value = serde_json::from_str(content).map_err(|e| e.to_string())?;
    // A card file may leave its board out (it is the folder's); one naming another is refused.
    if value.get("id").and_then(|v| v.as_str()) != Some(card)
        || value.get("boardId").is_some_and(|b| b.as_str() != Some(to))
    {
        return Err(invalid(card));
    }
    if content.len() as u64 > MAX_DATA_FILE_BYTES {
        return Err(tr(
            format!("La carte {card} dépasserait 5 Mo : pas déplacée."),
            format!("Card {card} would be over 5 MB: not moved."),
        ));
    }
    if src.live.exists() {
        if let Some(current) = changed_since(&src.live, Some(expected)).filter(|c| !c.is_empty()) {
            return Ok(Some(current));
        }
        refuse_unreadable(&dst.live, card)?;
        fs::create_dir_all(dst.live.parent().unwrap()).map_err(|e| e.to_string())?;
        write_atomic(&dst.live, content)?;
    } else if !dst.live.exists() {
        return Err(tr(
            format!("Carte {card} introuvable"),
            format!("Card {card} not found"),
        ));
    }
    for ((here, _), (there, _)) in src.followers.iter().zip(&dst.followers) {
        move_files(here, there)?;
    }
    if src.live.exists() {
        fs::remove_file(&src.live).map_err(|e| e.to_string())?;
    }
    Ok(None)
}

#[tauri::command]
pub(crate) async fn move_card_to_board(
    app: AppHandle,
    from: String,
    to: String,
    card: String,
    content: String,
    expected: String,
) -> Result<Option<String>, String> {
    let what = format!("déplacement de la carte {card}");
    let result = blocking(app, move |app| {
        let state = app.state::<AppState>();
        let root = data_root(&state)?;
        let places = [
            card_places(&root, &from, &card)?,
            card_places(&root, &to, &card)?,
        ];
        // Our own moves: the watcher shouldn't take them for another computer's.
        for p in &places {
            remember(&state, &root, &p.live, false);
            for (live, _) in &p.followers {
                remember(&state, &root, live, true);
            }
        }
        let moved = move_to_board(&root, &from, &to, &card, &content, &expected);
        for p in &places {
            forget_cached(&state.files, &p.live);
            for (live, _) in &p.followers {
                forget_cached(&state.files, live);
            }
        }
        moved
    })
    .await;
    logged(what, result)
}

pub(crate) fn read_archive_files(
    root: &Path,
    board: Option<&str>,
) -> Result<Vec<FileEntry>, String> {
    read_board_folders(root, "archive", board)
}

/// The conflict copies put away in the boards' conflicts/ folders (TOD-162).
#[tauri::command]
pub(crate) async fn read_conflicts(app: AppHandle) -> Result<Vec<FileEntry>, String> {
    blocking(app, move |app| {
        let state = app.state::<AppState>();
        read_board_folders(&data_root(&state)?, "conflicts", None)
    })
    .await
}

/// The JSON files of one folder of one board or of all.
fn read_board_folders(
    root: &Path,
    folder: &str,
    board: Option<&str>,
) -> Result<Vec<FileEntry>, String> {
    read_board_folders_up_to(root, folder, board, MAX_DATA_FILES, MAX_TOTAL_BYTES)
}

/// The archive or the conflict copies, under the same caps as a load (TOD-220): past
/// them, refused from the listing, before anything is read into memory.
fn read_board_folders_up_to(
    root: &Path,
    folder: &str,
    board: Option<&str>,
    max_files: usize,
    max_bytes: u64,
) -> Result<Vec<FileEntry>, String> {
    let boards: Vec<String> = match board {
        Some(b) if is_id(b) => vec![b.to_string()],
        Some(b) => return Err(invalid(b)),
        None => fs::read_dir(root.join("boards"))
            .map(|entries| {
                entries
                    .flatten()
                    .filter_map(|e| e.file_name().to_str().map(str::to_string))
                    .filter(|n| is_id(n))
                    .collect()
            })
            .unwrap_or_default(),
    };
    let mut listed = Vec::new();
    for b in boards {
        let Ok(dir) = resolve(root, &format!("boards/{b}/{folder}")) else {
            continue; // through a link: not read
        };
        if fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
            list_up_to(root, &dir, &mut listed, max_files);
        }
        if listed.len() > max_files {
            break;
        }
    }
    let bytes: u64 = listed
        .iter()
        .map(|l| l.len)
        .filter(|len| *len <= MAX_DATA_FILE_BYTES)
        .sum();
    if listed.len() > max_files || bytes > max_bytes {
        let (fr, en) = if folder == "archive" {
            ("L'archive", "The archive")
        } else {
            ("Les copies de conflit", "The conflict copies")
        };
        let why = tr(
            format!(
                "{fr} des tableaux dépasse {max_files} fichiers ou {} Mo : rien n'en est lu. Retire de « boards/…/{folder} » ce qui n'est pas à Todoom.",
                max_bytes / 1024 / 1024
            ),
            format!(
                "{en} of the boards is over {max_files} files or {} MB: none of it is read. Take out of « boards/…/{folder} » what isn't Todoom's.",
                max_bytes / 1024 / 1024
            ),
        );
        log::error!("{why}");
        return Err(why);
    }
    Ok(listed
        .into_iter()
        .filter(|l| l.len() <= MAX_DATA_FILE_BYTES)
        .filter_map(|l| {
            read_file(&l.path)
                .ok()
                .map(|content| FileEntry::new(l.rel, content))
        })
        .collect())
}

#[tauri::command]
pub(crate) async fn read_archive(
    app: AppHandle,
    board: Option<String>,
) -> Result<Vec<FileEntry>, String> {
    blocking(app, move |app| {
        let state = app.state::<AppState>();
        read_archive_files(&data_root(&state)?, board.as_deref())
    })
    .await
}

#[tauri::command]
pub(crate) async fn archive_card_files(
    app: AppHandle,
    board: String,
    card: String,
    back: bool,
) -> Result<(), String> {
    let what = format!(
        "{} de la carte {card}",
        if back { "retour" } else { "rangement" }
    );
    let result = blocking(app, move |app| {
        let state = app.state::<AppState>();
        let root = data_root(&state)?;
        let p = card_places(&root, &board, &card)?;
        // Our own moves: the watcher shouldn't take them for another computer's.
        remember(&state, &root, &p.live, false);
        remember(&state, &root, &p.cold, true);
        for (live, _) in &p.followers {
            remember(&state, &root, live, true);
        }
        let moved = move_card(&root, &board, &card, back);
        forget_cached(&state.files, &p.live);
        for (live, _) in &p.followers {
            forget_cached(&state.files, live);
        }
        moved
    })
    .await;
    logged(what, result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("todoom-archive-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn put(root: &Path, rel: &str, content: &str) {
        let path = root.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    const ARCHIVED: &str = r#"{"id":"c1","archivedAt":"2026-01-01T00:00:00.000Z"}"#;

    fn seed(root: &Path) {
        put(root, "boards/b/board.json", "{}");
        put(root, "boards/b/cards/c1.json", ARCHIVED);
        put(root, "boards/b/comments/c1/m1.json", r#"{"id":"m1"}"#);
        put(root, "boards/b/history/c1/PC.json", r#"{"events":[]}"#);
        put(root, "boards/b/attachments/c1/a1.json", r#"{"id":"a1"}"#);
        put(root, "boards/b/attachments/c1/a1-photo.png", "png");
        put(
            root,
            "boards/b/cards/c2.json",
            r#"{"id":"c2","archivedAt":null}"#,
        );
    }

    fn files(root: &Path) -> Vec<String> {
        fn walk(root: &Path, dir: &Path, out: &mut Vec<String>) {
            for e in fs::read_dir(dir).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    walk(root, &p, out);
                } else {
                    out.push(
                        p.strip_prefix(root)
                            .unwrap()
                            .to_string_lossy()
                            .replace('\\', "/"),
                    );
                }
            }
        }
        let mut out = Vec::new();
        walk(root, root, &mut out);
        out.sort();
        out
    }

    #[test]
    fn an_archived_card_goes_to_the_archive_with_what_follows_it_and_comes_back() {
        let root = temp("move");
        seed(&root);
        let before = files(&root);
        move_card(&root, "b", "c1", false).unwrap();
        assert_eq!(
            files(&root),
            vec![
                "boards/b/archive/c1/attachments/a1-photo.png",
                "boards/b/archive/c1/attachments/a1.json",
                "boards/b/archive/c1/card.json",
                "boards/b/archive/c1/comments/m1.json",
                "boards/b/archive/c1/history/PC.json",
                "boards/b/board.json",
                "boards/b/cards/c2.json",
            ]
        );
        // The load no longer sees it.
        let mut listed = Vec::new();
        list(&root, &root, &mut listed);
        assert!(listed.iter().all(|l| !l.rel.contains("archive")));
        // Done twice: nothing changes.
        move_card(&root, "b", "c1", false).unwrap();
        move_card(&root, "b", "c1", true).unwrap();
        assert_eq!(files(&root), before);
        move_card(&root, "b", "c1", true).unwrap();
        assert_eq!(files(&root), before);
        assert!(!root.join("boards/b/archive/c1").exists());
    }

    #[test]
    fn a_card_on_the_board_stays_there() {
        let root = temp("live");
        seed(&root);
        assert!(move_card(&root, "b", "c2", false).is_err());
        assert!(move_card(&root, "b", "c3", false).is_err());
        assert!(root.join("boards/b/cards/c2.json").exists());
    }

    const MOVED: &str = r#"{"id":"c1","boardId":"t","updatedAt":"3"}"#;

    #[test]
    fn a_card_moves_to_another_board_with_what_was_added_meanwhile() {
        let root = temp("board-move");
        seed(&root);
        put(
            &root,
            "boards/b/cards/c1.json",
            r#"{"id":"c1","boardId":"b","updatedAt":"2"}"#,
        );
        // A comment an agent added while the app was copying: still moved.
        put(&root, "boards/b/comments/c1/m2.json", r#"{"id":"m2"}"#);
        assert_eq!(move_to_board(&root, "b", "t", "c1", MOVED, "2"), Ok(None));
        let now = files(&root);
        for moved in [
            "boards/t/cards/c1.json",
            "boards/t/comments/c1/m1.json",
            "boards/t/comments/c1/m2.json",
            "boards/t/history/c1/PC.json",
            "boards/t/attachments/c1/a1.json",
            "boards/t/attachments/c1/a1-photo.png",
        ] {
            assert!(now.contains(&moved.to_string()), "{moved}: {now:?}");
        }
        assert!(
            now.iter().all(|f| !f.starts_with("boards/b/")
                || f.ends_with("c2.json")
                || f.ends_with("board.json")),
            "{now:?}"
        );
        // Done again: nothing changes.
        assert_eq!(move_to_board(&root, "b", "t", "c1", MOVED, "2"), Ok(None));
        assert_eq!(files(&root), now);
    }

    #[test]
    fn a_card_changed_meanwhile_is_given_back_and_nothing_moves() {
        let root = temp("board-stale");
        seed(&root);
        put(
            &root,
            "boards/b/cards/c1.json",
            r#"{"id":"c1","boardId":"b","updatedAt":"5"}"#,
        );
        let before = files(&root);
        let back = move_to_board(&root, "b", "t", "c1", MOVED, "2").unwrap();
        assert!(back.unwrap().contains(r#""updatedAt":"5""#));
        assert_eq!(files(&root), before);
        // Wrong ids, or a card that doesn't say where it goes: refused before anything.
        assert!(move_to_board(&root, "b", "../t", "c1", MOVED, "5").is_err());
        assert!(move_to_board(&root, "b", "u", "c1", MOVED, "5").is_err());
        assert!(move_to_board(&root, "b", "b", "c1", MOVED, "5").is_err());
        assert_eq!(files(&root), before);
    }

    #[test]
    fn a_board_move_cut_short_is_finished_by_doing_it_again() {
        let root = temp("board-half");
        seed(&root);
        // The card was written in t and its comments moved; the rest and the old card stayed.
        put(&root, "boards/t/cards/c1.json", MOVED);
        fs::remove_file(root.join("boards/b/cards/c1.json")).unwrap();
        assert_eq!(move_to_board(&root, "b", "t", "c1", MOVED, "2"), Ok(None));
        assert!(root.join("boards/t/history/c1/PC.json").exists());
        assert!(!root.join("boards/b/history/c1").exists());
        // Neither there nor there: not found.
        assert!(move_to_board(&root, "b", "t", "c9", r#"{"id":"c9","boardId":"t"}"#, "1").is_err());
    }

    #[test]
    fn an_interrupted_move_is_finished_by_doing_it_again() {
        let root = temp("half");
        seed(&root);
        // Its comments went, the card didn't.
        put(
            &root,
            "boards/b/archive/c1/comments/m0.json",
            r#"{"id":"m0"}"#,
        );
        fs::remove_file(root.join("boards/b/comments/c1/m1.json")).unwrap();
        put(
            &root,
            "boards/b/archive/c1/comments/m1.json",
            r#"{"id":"m1"}"#,
        );
        move_card(&root, "b", "c1", false).unwrap();
        assert!(root.join("boards/b/archive/c1/card.json").exists());
        assert!(root.join("boards/b/archive/c1/comments/m0.json").exists());
        assert!(!root.join("boards/b/comments/c1").exists());
    }

    #[test]
    fn coming_back_the_copy_on_the_board_wins() {
        let root = temp("wins");
        seed(&root);
        move_card(&root, "b", "c1", false).unwrap();
        put(
            &root,
            "boards/b/cards/c1.json",
            r#"{"id":"c1","archivedAt":null}"#,
        );
        move_card(&root, "b", "c1", true).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("boards/b/cards/c1.json")).unwrap(),
            r#"{"id":"c1","archivedAt":null}"#
        );
        assert!(root.join("boards/b/comments/c1/m1.json").exists());
        assert!(!root.join("boards/b/archive/c1").exists());
    }

    #[test]
    fn ids_are_checked_before_any_path_is_made() {
        let root = temp("ids");
        for (board, card) in [("..", "c1"), ("b", "../x"), ("b", ""), ("b/c", "c1")] {
            assert!(
                move_card(&root, board, card, false).is_err(),
                "{board} {card}"
            );
            assert!(
                move_card(&root, board, card, true).is_err(),
                "{board} {card}"
            );
        }
        assert!(read_archive_files(&root, Some("../b")).is_err());
    }

    #[test]
    fn the_archive_is_read_only_when_asked() {
        let root = temp("read");
        seed(&root);
        move_card(&root, "b", "c1", false).unwrap();
        put(&root, "boards/other/cards/x.json", "{}");
        let mut rels: Vec<String> = read_archive_files(&root, None)
            .unwrap()
            .into_iter()
            .map(|f| f.path)
            .collect();
        rels.sort();
        assert_eq!(
            rels,
            vec![
                "boards/b/archive/c1/attachments/a1.json",
                "boards/b/archive/c1/card.json",
                "boards/b/archive/c1/comments/m1.json",
                "boards/b/archive/c1/history/PC.json",
            ]
        );
        assert_eq!(read_archive_files(&root, Some("other")).unwrap().len(), 0);
        assert_eq!(read_archive_files(&root, Some("b")).unwrap().len(), 4);
    }

    #[test]
    fn the_archive_files_can_be_written_back_and_a_card_in_it_deleted() {
        for rel in [
            "boards/b/archive/c1/card.json",
            "boards/b/archive/c1/comments/m1.json",
            "boards/b/archive/c1/history/PC.json",
            "boards/b/archive/c1/attachments/a1.json",
        ] {
            assert!(allowed(rel, Access::Write), "{rel}");
        }
        assert!(allowed("boards/b/archive/c1", Access::Remove));
        for rel in [
            "boards/b/archive/c1/other.json",
            "boards/b/archive/c1/attachments/a1-photo.png",
            "boards/b/archive/../c1/card.json",
            "boards/b/archive/c1/comments/x/m1.json",
        ] {
            assert!(!allowed(rel, Access::Write), "{rel}");
        }
        assert!(!allowed("boards/b/archive", Access::Remove));
        assert!(!allowed("boards/b/archive/c1/card.json", Access::Remove));
    }

    #[test]
    fn a_snapshot_restore_writes_the_archive_back_and_never_empties_it() {
        let root = temp("snapshot");
        seed(&root);
        move_card(&root, "b", "c1", false).unwrap();
        let snapshot: SnapshotFile = serde_json::from_str(
            r#"{"files":{"boards/b/board.json":"{}","boards/b/archive/c9/card.json":"{\"id\":\"c9\"}"}}"#,
        )
        .unwrap();
        restore_into(&root, &snapshot).unwrap();
        assert!(root.join("boards/b/archive/c1/card.json").exists());
        assert!(root.join("boards/b/archive/c9/card.json").exists());
        assert!(!root.join("boards/b/cards/c2.json").exists());
    }

    /// Run by hand on a copy of a real data folder (TOD-125), never on the folder itself:
    /// TODOOM_COPY=<copy> cargo test real_folder -- --ignored --nocapture
    /// Every archived card goes to the archive and comes back, every file as it was.
    #[test]
    #[ignore]
    fn real_folder_copy_files_away_and_back_unchanged() {
        let root = PathBuf::from(std::env::var("TODOOM_COPY").expect("TODOOM_COPY"));
        assert!(
            !root.ends_with("Todoom"),
            "a copy, not the data folder itself"
        );
        let bytes = |root: &Path| -> Vec<(String, Vec<u8>)> {
            files(root)
                .into_iter()
                .map(|r| {
                    let content = fs::read(root.join(&r)).unwrap();
                    (r, content)
                })
                .collect()
        };
        let before = bytes(&root);
        let mut moved = 0;
        for board in fs::read_dir(root.join("boards")).unwrap().flatten() {
            let board = board.file_name().to_string_lossy().to_string();
            let Ok(cards) = fs::read_dir(root.join("boards").join(&board).join("cards")) else {
                continue;
            };
            for card in cards.flatten() {
                let name = card.file_name().to_string_lossy().to_string();
                let Some(id) = name.strip_suffix(".json") else {
                    continue;
                };
                if !is_id(id) || !is_archived_card(&card.path(), id).unwrap_or(false) {
                    continue;
                }
                move_card(&root, &board, id, false).unwrap();
                assert!(!card.path().exists(), "{board}/{id} left on the board");
                let mut listed = Vec::new();
                list(&root, &root, &mut listed);
                assert!(
                    listed.iter().all(|l| {
                        l.rel != format!("boards/{board}/cards/{id}.json")
                            && FOLLOWERS
                                .iter()
                                .all(|k| !l.rel.starts_with(&format!("boards/{board}/{k}/{id}/")))
                    }),
                    "{board}/{id} still loaded"
                );
                moved += 1;
            }
        }
        let cold = read_archive_files(&root, None).unwrap().len();
        println!("{moved} cartes rangées, {cold} fichiers JSON lus dans l'archive");
        for board in fs::read_dir(root.join("boards")).unwrap().flatten() {
            let board = board.file_name().to_string_lossy().to_string();
            let Ok(cards) = fs::read_dir(root.join("boards").join(&board).join("archive")) else {
                continue;
            };
            for card in cards.flatten() {
                move_card(&root, &board, &card.file_name().to_string_lossy(), true).unwrap();
            }
            let _ = fs::remove_dir(root.join("boards").join(&board).join("archive"));
        }
        assert_eq!(bytes(&root), before, "every file back as it was");
    }

    #[test]
    fn an_archive_over_the_caps_is_refused_before_it_is_read() {
        let root = temp("archive-caps");
        put(&root, "boards/b1/archive/c1/card.json", r#"{"id":"c1"}"#);
        put(&root, "boards/b1/archive/c2/card.json", r#"{"id":"c2"}"#);
        put(&root, "boards/b2/archive/c3/card.json", r#"{"id":"c3"}"#);
        assert_eq!(
            read_board_folders_up_to(&root, "archive", None, 10, 1024)
                .unwrap()
                .len(),
            3
        );
        let files = read_board_folders_up_to(&root, "archive", None, 2, 1024)
            .err()
            .unwrap();
        assert!(files.contains("archive"), "{files}");
        let bytes = read_board_folders_up_to(&root, "archive", None, 10, 20)
            .err()
            .unwrap();
        assert!(bytes.contains("archive"), "{bytes}");
        assert!(
            read_board_folders_up_to(&root, "conflicts", None, 2, 20)
                .unwrap()
                .is_empty()
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn archive_paths_are_told_apart() {
        let root = Path::new("/data");
        assert!(in_archive(
            root,
            Path::new("/data/boards/b/archive/c1/card.json")
        ));
        assert!(in_archive(root, Path::new("/data/boards/b/archive")));
        assert!(!in_archive(root, Path::new("/data/boards/b/cards/c1.json")));
    }
}
