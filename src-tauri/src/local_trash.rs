use super::*;

// ---- Local trash (TOD-260) --------------------------------------------------
// What is deleted for good from the data folder is copied first into a folder of
// this computer, outside Drive, next to the snapshots, and kept 30 days: snapshots
// hold the JSON files, never the attached files themselves. One folder per
// deletion: <trash>/<name>/entry.json, and the removed files under data/, at their
// path in the data folder. The command and `todoom serve` write and read the same
// layout (cli/localTrash.ts); the rules are those of src/lib/localTrash.ts.

/// How long a deletion stays.
const KEEP_DAYS: u64 = 30;
/// Past it, the oldest deletions go first; the latest always stays.
const MAX_TRASH_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_LABEL: usize = 200;

/// Deletions are written one at a time: a card and its comments, removed by
/// several calls, add to the same entry.json.
static TRASH_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn trash_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("trash"))
}

/// What the page calls a deletion, and the deletion it belongs to.
#[derive(Deserialize, Clone)]
pub(crate) struct TrashTag {
    pub(crate) group: String,
    pub(crate) label: String,
}

pub(crate) fn is_trash_name(name: &str) -> bool {
    is_snapshot_name(name)
}

/// A path of the data folder the trash may take and give back: under a board's
/// folder, each part a plain name. Anything else is never written back.
pub(crate) fn is_trash_path(rel: &str) -> bool {
    let parts: Vec<&str> = rel.split('/').collect();
    parts.len() >= 2
        && parts[0] == "boards"
        && is_id(parts[1])
        && parts.iter().all(|p| {
            !p.is_empty()
                && p.len() <= 160
                && *p != "."
                && *p != ".."
                && !p.starts_with('.')
                && p.chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ' ' | '-'))
        })
}

/// What a removed path is: the board and card it belongs to, and its kind.
fn kind_of(rel: &str) -> (&'static str, Option<String>, Option<String>) {
    let parts: Vec<&str> = rel.split('/').collect();
    let board = parts.get(1).map(|s| s.to_string());
    let card = parts
        .get(3)
        .map(|s| s.trim_end_matches(".json").to_string());
    let kind = match (parts.get(2).copied(), parts.len()) {
        (None, _) => "board",
        (Some("cards" | "archive"), _) => "card",
        (Some("attachments"), 5) => "attachment",
        (Some("comments"), 5) => "comment",
        _ => "files",
    };
    (kind, board, if kind == "board" { None } else { card })
}

fn kind_of_paths(paths: &[String]) -> &'static str {
    let kinds: Vec<&str> = paths.iter().map(|p| kind_of(p).0).collect();
    if kinds.contains(&"board") {
        "board"
    } else if kinds.contains(&"card") {
        "card"
    } else if kinds.iter().all(|k| *k == kinds[0]) {
        kinds[0]
    } else {
        "files"
    }
}

/// Days since 1970-01-01 to (year, month, day), proleptic Gregorian.
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// An instant as 2026-12-21T14:03:09.000Z.
pub(crate) fn iso(time: SystemTime) -> String {
    let secs = time
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs()) as i64;
    let (y, m, d) = civil(secs.div_euclid(86_400));
    let s = secs.rem_euclid(86_400);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.000Z",
        s / 3600,
        s % 3600 / 60,
        s % 60
    )
}

/// A new deletion's name: its date (UTC), then a few letters of the clock.
fn new_name(now: SystemTime) -> String {
    let stamp = iso(now);
    let nanos = now
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |d| d.subsec_nanos());
    format!(
        "{}_{}_{:x}{:x}",
        &stamp[..10],
        stamp[11..19].replace(':', "-"),
        nanos,
        std::process::id() % 4096
    )
}

fn clip(label: &str) -> String {
    let flat = label.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() > MAX_LABEL {
        format!("{}…", flat.chars().take(MAX_LABEL - 1).collect::<String>())
    } else {
        flat
    }
}

/// Copies a file or folder, links neither followed nor copied; gives the bytes copied.
fn copy_counted(from: &Path, to: &Path) -> std::io::Result<u64> {
    let meta = match fs::symlink_metadata(from) {
        Ok(m) => m,
        Err(_) => return Ok(0),
    };
    if meta.file_type().is_symlink() {
        return Ok(0);
    }
    if meta.is_dir() {
        fs::create_dir_all(to)?;
        let mut n = 0;
        for entry in fs::read_dir(from)? {
            let entry = entry?;
            n += copy_counted(&entry.path(), &to.join(entry.file_name()))?;
        }
        return Ok(n);
    }
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::copy(from, to)
}

fn join_rel(base: &Path, rel: &str) -> PathBuf {
    rel.split('/')
        .fold(base.to_path_buf(), |p, part| p.join(part))
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Entry {
    #[serde(default, skip_deserializing)]
    name: String,
    kind: String,
    label: String,
    board_id: Option<String>,
    card_id: Option<String>,
    deleted_at: String,
    by: serde_json::Value,
    paths: Vec<String>,
    #[serde(default)]
    size: u64,
}

fn read_entry(dir: &Path, name: &str) -> Option<Entry> {
    if !is_trash_name(name) {
        return None;
    }
    let text = fs::read_to_string(dir.join(name).join("entry.json")).ok()?;
    let mut e: Entry = serde_json::from_str(&text).ok()?;
    let kinds = ["board", "card", "attachment", "comment", "files"];
    if !kinds.contains(&e.kind.as_str())
        || e.paths.is_empty()
        || !e.paths.iter().all(|p| is_trash_path(p))
        || e.deleted_at.len() < 10
    {
        return None;
    }
    e.name = name.to_string();
    e.label = clip(&e.label);
    Some(e)
}

fn entries(dir: &Path) -> Vec<Entry> {
    let mut out: Vec<Entry> = fs::read_dir(dir)
        .map(|r| {
            r.flatten()
                .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                .filter_map(|e| read_entry(dir, &e.file_name().to_string_lossy()))
                .collect()
        })
        .unwrap_or_default();
    out.sort_by(|a, b| {
        b.deleted_at
            .cmp(&a.deleted_at)
            .then_with(|| b.name.cmp(&a.name))
    });
    out
}

/// Drops what is past its 30 days, then the oldest while over the size limit; the
/// newest, and `keep`, always stay.
pub(crate) fn prune(dir: &Path, keep: Option<&str>, now: SystemTime, max_bytes: u64) {
    let limit = iso(now - Duration::from_secs(KEEP_DAYS * 24 * 3600));
    let mut total = 0;
    for (i, e) in entries(dir).iter().enumerate() {
        total += e.size;
        if i > 0 && (e.deleted_at < limit || total > max_bytes) && Some(e.name.as_str()) != keep {
            let _ = fs::remove_dir_all(dir.join(&e.name));
        }
    }
}

/// Copies `rel` of the data folder into a deletion of the trash, before it is
/// removed. A copy that fails is an error: then nothing is removed. Nothing there:
/// nothing written.
pub(crate) fn keep_in_trash(
    root: &Path,
    dir: &Path,
    rel: &str,
    tag: &TrashTag,
    host: &str,
    now: SystemTime,
) -> Result<Option<String>, String> {
    let from = resolve(root, rel)?;
    if fs::symlink_metadata(&from).is_err() {
        return Ok(None);
    }
    if !is_trash_path(rel) {
        return Err(format!("{rel} n'est pas un chemin de tableau"));
    }
    refuse_links(root, &from)?;
    let _guard = TRASH_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let name = if is_trash_name(&tag.group) {
        tag.group.clone()
    } else {
        new_name(now)
    };
    let before = read_entry(dir, &name);
    let copied = copy_counted(&from, &join_rel(&dir.join(&name).join("data"), rel))
        .map_err(|e| e.to_string())?;
    let mut paths = before.as_ref().map(|b| b.paths.clone()).unwrap_or_default();
    if !paths.iter().any(|p| p == rel) {
        paths.push(rel.to_string());
    }
    let (_, board_id, card_id) = kind_of(&paths[0]);
    let entry = Entry {
        name: String::new(),
        kind: kind_of_paths(&paths).to_string(),
        label: clip(
            before
                .as_ref()
                .map(|b| b.label.as_str())
                .filter(|l| !l.is_empty())
                .unwrap_or(&tag.label),
        ),
        board_id,
        card_id,
        deleted_at: before
            .as_ref()
            .map_or_else(|| iso(now), |b| b.deleted_at.clone()),
        by: serde_json::json!({ "host": host }),
        paths,
        size: before.as_ref().map_or(0, |b| b.size) + copied,
    };
    let json = serde_json::to_string_pretty(&entry).map_err(|e| e.to_string())?;
    write_atomic(&dir.join(&name).join("entry.json"), &json)?;
    prune(dir, Some(&name), now, MAX_TRASH_BYTES);
    Ok(Some(name))
}

fn files_under(base: &Path, rel: &str, out: &mut Vec<String>) {
    let path = join_rel(base, rel);
    let Ok(meta) = fs::symlink_metadata(&path) else {
        return;
    };
    if meta.file_type().is_symlink() {
        return;
    }
    if meta.is_dir() {
        for entry in fs::read_dir(&path).into_iter().flatten().flatten() {
            files_under(
                base,
                &format!("{rel}/{}", entry.file_name().to_string_lossy()),
                out,
            );
        }
    } else if meta.is_file() {
        out.push(rel.to_string());
    }
}

#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct TrashRestored {
    restored: String,
    label: String,
    files: usize,
}

/// Puts a deletion's files back where they were, then drops it. Refused, before
/// anything is written, when one of them is there again: nothing is overwritten.
pub(crate) fn restore_from_trash(
    root: &Path,
    dir: &Path,
    name: &str,
) -> Result<TrashRestored, String> {
    let entry = read_entry(dir, name).ok_or_else(|| {
        tr(
            format!("« {name} » n'est pas dans la corbeille locale."),
            format!("« {name} » is not in the local trash."),
        )
    })?;
    let base = dir.join(name).join("data");
    let mut files = Vec::new();
    for p in &entry.paths {
        files_under(&base, p, &mut files);
    }
    files.retain(|rel| is_trash_path(rel));
    for rel in &files {
        let target = resolve(root, rel)?;
        refuse_links(root, &target)?;
        if fs::symlink_metadata(&target).is_ok() {
            return Err(tr(
                format!(
                    "Restauration refusée : {rel} existe déjà dans le dossier Todoom, rien n'a été remis."
                ),
                format!(
                    "Restore refused: {rel} is already in the Todoom folder, nothing was put back."
                ),
            ));
        }
    }
    for rel in &files {
        let target = resolve(root, rel)?;
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let tmp = target.with_extension("tmp-restore");
        fs::copy(join_rel(&base, rel), &tmp).map_err(|e| e.to_string())?;
        fs::rename(&tmp, &target).map_err(|e| e.to_string())?;
    }
    fs::remove_dir_all(dir.join(name)).map_err(|e| e.to_string())?;
    Ok(TrashRestored {
        restored: entry.name,
        label: entry.label,
        files: files.len(),
    })
}

#[tauri::command]
pub(crate) async fn list_local_trash(app: AppHandle) -> Result<Vec<Entry>, String> {
    blocking(app, |app| {
        let dir = trash_dir(app)?;
        prune(&dir, None, SystemTime::now(), MAX_TRASH_BYTES);
        Ok(entries(&dir))
    })
    .await
}

#[tauri::command]
pub(crate) async fn restore_local_trash(
    app: AppHandle,
    name: String,
) -> Result<TrashRestored, String> {
    let what = format!("restauration de {name} depuis la corbeille locale");
    let result = blocking(app, move |app| {
        let state = app.state::<AppState>();
        let root = data_root(&state)?;
        let restored = restore_from_trash(&root, &trash_dir(app)?, &name)?;
        forget_cached(&state.files, &root);
        Ok(restored)
    })
    .await;
    logged(what, result)
}

#[tauri::command]
pub(crate) async fn empty_local_trash(app: AppHandle, name: Option<String>) -> Result<(), String> {
    blocking(app, move |app| {
        let dir = trash_dir(app)?;
        match name {
            Some(n) if is_trash_name(&n) => remove_target(&dir.join(n)),
            Some(n) => Err(format!("{n} ?")),
            None => {
                for e in entries(&dir) {
                    remove_target(&dir.join(&e.name))?;
                }
                Ok(())
            }
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("todoom-trash-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn tag(group: &str, label: &str) -> TrashTag {
        TrashTag {
            group: group.into(),
            label: label.into(),
        }
    }

    #[test]
    fn dates_are_written_as_iso() {
        assert_eq!(iso(SystemTime::UNIX_EPOCH), "1970-01-01T00:00:00.000Z");
        let t = SystemTime::UNIX_EPOCH + Duration::from_secs(1_798_200_189);
        assert_eq!(iso(t), "2026-12-25T12:03:09.000Z");
        assert!(is_trash_name(&new_name(t)));
    }

    #[test]
    fn a_purged_board_is_kept_with_its_attachments_and_restored() {
        let root = temp("purge");
        let data = root.join("data");
        let board = data.join("boards/b1");
        fs::create_dir_all(board.join("cards")).unwrap();
        fs::create_dir_all(board.join("attachments/c1")).unwrap();
        fs::write(board.join("board.json"), r#"{"id":"b1"}"#).unwrap();
        fs::write(board.join("cards/c1.json"), r#"{"id":"c1"}"#).unwrap();
        fs::write(board.join("attachments/c1/a1-photo.png"), [0u8, 1, 2]).unwrap();
        let trash = root.join("trash");
        let now = SystemTime::now();
        let name = keep_in_trash(
            &data,
            &trash,
            "boards/b1",
            &tag("", "Tableau « B1 »"),
            "PC",
            now,
        )
        .unwrap()
        .unwrap();
        fs::remove_dir_all(&board).unwrap();
        let listed = entries(&trash);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].kind, "board");
        assert_eq!(listed[0].label, "Tableau « B1 »");
        assert_eq!(listed[0].board_id.as_deref(), Some("b1"));
        assert_eq!(listed[0].size, 3 + 11 + 11);
        let r = restore_from_trash(&data, &trash, &name).unwrap();
        assert_eq!(r.files, 3);
        assert_eq!(
            fs::read(board.join("attachments/c1/a1-photo.png")).unwrap(),
            [0, 1, 2]
        );
        assert!(entries(&trash).is_empty());
        // Nothing there: nothing kept.
        assert_eq!(
            keep_in_trash(&data, &trash, "boards/gone", &tag("", "x"), "PC", now).unwrap(),
            None
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_card_and_its_comments_are_one_deletion_and_a_file_there_again_is_never_overwritten() {
        let root = temp("card");
        let data = root.join("data");
        fs::create_dir_all(data.join("boards/b1/cards")).unwrap();
        fs::create_dir_all(data.join("boards/b1/comments/c1")).unwrap();
        fs::write(data.join("boards/b1/cards/c1.json"), "{}").unwrap();
        fs::write(data.join("boards/b1/comments/c1/m1.json"), "{}").unwrap();
        let trash = root.join("trash");
        let now = SystemTime::now();
        let t = tag("2026-12-21_10-00-00_g1", "TOD-1 « Carte »");
        keep_in_trash(&data, &trash, "boards/b1/cards/c1.json", &t, "PC", now).unwrap();
        keep_in_trash(&data, &trash, "boards/b1/comments/c1", &t, "PC", now).unwrap();
        let listed = entries(&trash);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].kind, "card");
        assert_eq!(listed[0].card_id.as_deref(), Some("c1"));
        assert_eq!(
            listed[0].paths,
            ["boards/b1/cards/c1.json", "boards/b1/comments/c1"]
        );
        // The card is there again (undone): nothing is put back.
        let err = restore_from_trash(&data, &trash, "2026-12-21_10-00-00_g1").unwrap_err();
        assert!(err.contains("boards/b1/"), "{err}");
        assert_eq!(entries(&trash).len(), 1);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn old_deletions_go_after_30_days_and_the_oldest_past_the_size_limit() {
        let root = temp("prune");
        let data = root.join("data");
        fs::create_dir_all(data.join("boards/b1/cards")).unwrap();
        let trash = root.join("trash");
        let day = Duration::from_secs(24 * 3600);
        let now = SystemTime::now();
        for (i, age) in [40u64, 10, 5, 1].iter().enumerate() {
            fs::write(
                data.join(format!("boards/b1/cards/c{i}.json")),
                "0123456789",
            )
            .unwrap();
            let when = now - day * (*age as u32);
            keep_in_trash(
                &data,
                &trash,
                &format!("boards/b1/cards/c{i}.json"),
                &tag(&format!("n{i}"), "x"),
                "PC",
                when,
            )
            .unwrap();
        }
        prune(&trash, None, now, MAX_TRASH_BYTES);
        let names: Vec<String> = entries(&trash).into_iter().map(|e| e.name).collect();
        assert_eq!(names, ["n3", "n2", "n1"]);
        prune(&trash, None, now, 25);
        let names: Vec<String> = entries(&trash).into_iter().map(|e| e.name).collect();
        assert_eq!(names, ["n3", "n2"]);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn only_paths_of_a_board_go_in_and_come_back() {
        assert!(is_trash_path("boards/b1"));
        assert!(is_trash_path("boards/b1/attachments/c1/a1-plan v2.pdf"));
        assert!(!is_trash_path("settings.json"));
        assert!(!is_trash_path("boards/../x"));
        assert!(!is_trash_path("boards/b1/../../x"));
        assert!(!is_trash_path("boards/b1/.hidden"));
        assert!(!is_trash_path("boards/b1/a\\b"));
    }
}
