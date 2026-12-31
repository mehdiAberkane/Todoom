use super::*;
use flate2::{Compression, read::GzDecoder, write::GzEncoder};
use std::collections::BTreeMap;
use std::io::{Read, Write};

// ---- Snapshots -------------------------------------------------------------
// A dated copy of the data files, kept on this computer, outside the synced
// folder: a sync incident or a script that damages files can't take them too.
// One JSON file per snapshot: { version, createdAt, host, files: { path: content } }, packed
// with gzip since TOD-319 (<name>.json.gz, five times smaller), plain before it (<name>.json).
// Both are read and restored, here as in cli/snapshotFiles.ts.
// Attached files themselves aren't in it (only their descriptions): too big.

pub(crate) fn snapshots_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("snapshots");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// A snapshot's name, as the UI makes it (2026-11-22, 2026-11-22_09-30-00_manual): no path in it.
pub(crate) fn is_snapshot_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 80
        && !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// The files a snapshot can be in: packed, then plain.
pub(crate) fn snapshot_paths(app: &AppHandle, name: &str) -> Result<[PathBuf; 2], String> {
    if !is_snapshot_name(name) {
        return Err(tr(
            format!("Nom d'instantané invalide : {name}"),
            format!("Invalid snapshot name: {name}"),
        ));
    }
    let dir = snapshots_dir(app)?;
    Ok([
        dir.join(format!("{name}.json.gz")),
        dir.join(format!("{name}.json")),
    ])
}

/// The file a snapshot is in.
fn snapshot_path(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    let [packed, plain] = snapshot_paths(app, name)?;
    Ok(if packed.exists() { packed } else { plain })
}

pub(crate) fn pack(text: &str) -> Result<Vec<u8>, String> {
    let mut out = GzEncoder::new(Vec::new(), Compression::default());
    out.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    out.finish().map_err(|e| e.to_string())
}

/// A snapshot's text, packed or not; refused over `max`, even once unpacked: a small
/// file can hold a huge one.
pub(crate) fn read_snapshot(path: &Path, max: u64) -> Result<String, String> {
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    check_snapshot_size(file.metadata().map_err(|e| e.to_string())?.len(), max)?;
    let mut text = String::new();
    let read = if path.extension().is_some_and(|e| e == "gz") {
        GzDecoder::new(file).take(max + 1).read_to_string(&mut text)
    } else {
        file.take(max + 1).read_to_string(&mut text)
    };
    // Past the limit, the cut may fall inside a character: the size says it first.
    let size = text.len() as u64;
    match read {
        Err(e) => Err(tr(
            format!("Instantané abîmé : {e}"),
            format!("Damaged snapshot: {e}"),
        )),
        Ok(_) => check_snapshot_size(size, max).map(|()| text),
    }
}

/// The most data a snapshot holds: the same as a load (TOD-270), so that a folder
/// that loads is also saved and restored. Today's folder makes a few MB.
pub(crate) const MAX_SNAPSHOT_DATA_BYTES: u64 = MAX_TOTAL_BYTES;

/// The biggest snapshot file written or read back. Its data, escaped inside JSON
/// strings, takes more room than the files: this leaves that room, under the longest
/// string JavaScript holds (about 512 MB), so that the command and the server can read
/// it too, while keeping a runaway file (or one put in the snapshots folder) out of memory.
pub(crate) const MAX_SNAPSHOT_BYTES: u64 = 480 * 1024 * 1024;
const _: () = assert!(
    MAX_SNAPSHOT_BYTES >= 2 * MAX_SNAPSHOT_DATA_BYTES && MAX_TOTAL_BYTES == 200 * 1024 * 1024
);

fn mb(n: u64) -> u64 {
    n.div_ceil(1024 * 1024)
}

/// Refuses a snapshot holding more data than a load takes, saying how much, rather
/// than writing part of it.
pub(crate) fn check_snapshot_data(bytes: u64, max: u64) -> Result<(), String> {
    if bytes <= max {
        return Ok(());
    }
    Err(tr(
        format!(
            "Instantané refusé : {} Mo de données, plus que la limite de {} Mo. Archive ou supprime des cartes terminées pour l'alléger.",
            mb(bytes),
            mb(max)
        ),
        format!(
            "Snapshot refused: {} MB of data, over the {} MB limit. Archive or delete finished cards to lighten it.",
            mb(bytes),
            mb(max)
        ),
    ))
}

/// Refuses a snapshot over `max` (MAX_SNAPSHOT_BYTES), before it is parsed.
pub(crate) fn check_snapshot_size(size: u64, max: u64) -> Result<(), String> {
    if size <= max {
        return Ok(());
    }
    Err(tr(
        format!(
            "Instantané refusé : {} Mo, plus que la limite de {} Mo.",
            mb(size),
            mb(max)
        ),
        format!(
            "Snapshot refused: {} MB, over the {} MB limit.",
            mb(size),
            mb(max)
        ),
    ))
}

#[derive(Serialize)]
pub(crate) struct SnapshotInfo {
    name: String,
    size: u64,
}

#[tauri::command]
pub(crate) async fn list_snapshots(app: AppHandle) -> Result<Vec<SnapshotInfo>, String> {
    blocking(app, |app| {
        let mut out = Vec::new();
        for entry in fs::read_dir(snapshots_dir(app)?)
            .map_err(|e| e.to_string())?
            .flatten()
        {
            let path = entry.path();
            let Some(name) = path
                .file_name()
                .and_then(|n| n.to_str())
                .and_then(|n| n.strip_suffix(".json.gz").or(n.strip_suffix(".json")))
            else {
                continue;
            };
            if !is_snapshot_name(name) {
                continue;
            }
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            out.push(SnapshotInfo {
                name: name.to_string(),
                size,
            });
        }
        // The same in both forms (one left by an older version): one snapshot, the packed one.
        out.sort_by(|a, b| b.name.cmp(&a.name).then(a.size.cmp(&b.size)));
        out.dedup_by(|a, b| a.name == b.name);
        Ok(out)
    })
    .await
}

/// A snapshot as it is written, the same as snapshotOf in snapshots.ts (snapshot.cases.json).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    version: u8,
    created_at: String,
    host: String,
    files: BTreeMap<String, String>,
}

impl Snapshot {
    /// The data it holds, in bytes as on the disk.
    pub(crate) fn data_bytes(&self) -> u64 {
        self.files.values().map(|c| c.len() as u64).sum()
    }
}

/// The files a restore may write back, the presence files apart. Not the agent's state,
/// the conflict copies, nor a file with a name Todoom doesn't write (TOD-216).
pub(crate) fn restorable(rel: &str) -> bool {
    allowed(rel, Access::Write) && !rel.starts_with(".presence/")
}

/// A snapshot of the files read; those that aren't valid JSON are left out: they would
/// be restored broken, and the last good copy is in an earlier snapshot.
pub(crate) fn snapshot_of(files: Vec<FileEntry>, host: String, now: SystemTime) -> Snapshot {
    let files = files
        .into_iter()
        .map(FileEntry::into_parts)
        .filter(|(rel, content)| {
            restorable(rel) && serde_json::from_str::<serde::de::IgnoredAny>(content).is_ok()
        })
        .collect();
    Snapshot {
        version: 1,
        created_at: iso(now),
        host,
        files,
    }
}

/// Copies the data files into a snapshot, straight from the folder and the cache: the
/// page never holds them (TOD-253). False when some aren't downloaded yet, as the copy
/// would miss them. The archive kept apart is in it too (TOD-122): refused, over the caps
/// of a load, the snapshot fails and says why rather than leaving it out unseen.
#[tauri::command]
pub(crate) async fn take_snapshot(app: AppHandle, name: String) -> Result<bool, String> {
    let what = format!("instantané {name}");
    let result = blocking(app, move |app| {
        let started = Instant::now();
        let [path, plain] = snapshot_paths(app, &name)?;
        let state = app.state::<AppState>();
        let root = data_root(&state)?;
        let loaded = load_files_since(
            &root,
            &state.files,
            &state.reading,
            LOAD_DEADLINE,
            read_file,
            None,
        )?;
        let Some(mut files) = loaded.whole() else {
            return Ok(false);
        };
        files.extend(read_archive_files(&root, None)?);
        let snapshot = snapshot_of(files, hostname(), SystemTime::now());
        check_snapshot_data(snapshot.data_bytes(), MAX_SNAPSHOT_DATA_BYTES)?;
        let content = serde_json::to_string(&snapshot).map_err(|e| e.to_string())?;
        check_snapshot_size(content.len() as u64, MAX_SNAPSHOT_BYTES)?;
        write_atomic(&path, pack(&content)?)?;
        remove_target(&plain)?;
        log::info!(
            "instantané {name} : {} fichiers en {} ms",
            snapshot.files.len(),
            started.elapsed().as_millis()
        );
        Ok(true)
    })
    .await;
    logged(what, result)
}

#[tauri::command]
pub(crate) async fn delete_snapshot(app: AppHandle, name: String) -> Result<(), String> {
    blocking(app, move |app| {
        snapshot_paths(app, &name)?
            .iter()
            .try_for_each(|path| remove_target(path))
    })
    .await
}

#[derive(Deserialize)]
pub(crate) struct SnapshotFile {
    files: HashMap<String, String>,
}

#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct Restored {
    written: usize,
    removed: usize,
    /// The snapshot's files with a name Todoom doesn't write, left out (TOD-216).
    skipped: Vec<String>,
}

/// The files of a snapshot a restore would write, and those left out, everything checked
/// first: a path out of the folder or a damaged file refuses the whole snapshot. Nothing is
/// written, so this alone is the dry run made after each snapshot (TOD-259).
#[allow(clippy::type_complexity)]
fn checked(snapshot: &SnapshotFile) -> Result<(Vec<(&String, &String)>, Vec<String>), String> {
    let stays_inside = |rel: &str| {
        rel.split('/')
            .all(|p| !p.is_empty() && p != "." && p != ".." && !p.contains(['\\', ':']))
    };
    if let Some(rel) = snapshot.files.keys().find(|rel| !stays_inside(rel)) {
        return Err(tr(
            format!("Instantané refusé : {rel} sort du dossier Todoom."),
            format!("Snapshot refused: {rel} leaves the Todoom folder."),
        ));
    }
    let mut skipped: Vec<String> = snapshot
        .files
        .keys()
        .filter(|rel| !restorable(rel))
        .cloned()
        .collect();
    skipped.sort();
    let files: Vec<(&String, &String)> = snapshot
        .files
        .iter()
        .filter(|(rel, _)| restorable(rel))
        .collect();
    for (rel, content) in &files {
        serde_json::from_str::<serde_json::Value>(content).map_err(|_| {
            tr(
                format!("Instantané abîmé : {rel}"),
                format!("Damaged snapshot: {rel}"),
            )
        })?;
    }
    Ok((files, skipped))
}

/// Puts the data files back as in the snapshot: each one written (even over a
/// file that became unreadable), then the data files made since removed (TOD-150). Only
/// paths the UI may write are touched; the presence files are left alone. A file of the
/// snapshot with another name (a Drive copy « board (1).json ») is left out and said,
/// not a reason to refuse the whole snapshot (TOD-216).
pub(crate) fn restore_into(root: &Path, snapshot: &SnapshotFile) -> Result<Restored, String> {
    let (files, skipped) = checked(snapshot)?;
    // Written first, removed after: cut short, a restore leaves what was there.
    for (rel, content) in &files {
        let target = resolve(root, rel)?;
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        write_atomic(&target, content)?;
    }
    let mut listed = Vec::new();
    list(root, root, &mut listed);
    let mut removed = 0;
    for l in &listed {
        if l.rel.starts_with(".presence/")
            || !allowed(&l.rel, Access::Write)
            || snapshot.files.contains_key(&l.rel)
        {
            continue;
        }
        fs::remove_file(&l.path).map_err(|e| e.to_string())?;
        removed += 1;
    }
    Ok(Restored {
        written: files.len(),
        removed,
        skipped,
    })
}

/// What a dry run of a restore found: when the snapshot was made, how many files it
/// would write, those it leaves out.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SnapshotCheck {
    created_at: Option<String>,
    files: usize,
    skipped: Vec<String>,
}

/// Reads and checks a snapshot as a restore does, nothing written; the reason when it
/// would be refused (TOD-259).
pub(crate) fn check_file(path: &Path) -> Result<SnapshotCheck, String> {
    let raw = read_snapshot(path, MAX_SNAPSHOT_BYTES)?;
    let snapshot: SnapshotFile = serde_json::from_str(&raw).map_err(|e| {
        tr(
            format!("Instantané abîmé : {e}"),
            format!("Damaged snapshot: {e}"),
        )
    })?;
    let (files, skipped) = checked(&snapshot)?;
    let created_at = serde_json::from_str::<serde_json::Value>(&raw)
        .ok()
        .and_then(|v| Some(v.get("createdAt")?.as_str()?.to_string()));
    Ok(SnapshotCheck {
        created_at,
        files: files.len(),
        skipped,
    })
}

#[tauri::command]
pub(crate) async fn check_snapshot(app: AppHandle, name: String) -> Result<SnapshotCheck, String> {
    blocking(app, move |app| check_file(&snapshot_path(app, &name)?)).await
}

#[tauri::command]
pub(crate) async fn restore_snapshot(app: AppHandle, name: String) -> Result<Restored, String> {
    let what = format!("restauration de l'instantané {name}");
    let result = blocking(app, move |app| {
        let path = snapshot_path(app, &name)?;
        let raw = read_snapshot(&path, MAX_SNAPSHOT_BYTES)?;
        let snapshot: SnapshotFile = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        let state = app.state::<AppState>();
        let root = data_root(&state)?;
        // Our own writes: the watcher shouldn't take them for another computer's.
        remember(&state, &root, &root, true);
        let restored = restore_into(&root, &snapshot)?;
        state.files.lock().unwrap().clear();
        log::info!(
            "instantané {name} restauré : {} fichiers écrits, {} supprimés",
            restored.written,
            restored.removed
        );
        Ok(restored)
    })
    .await;
    logged(what, result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_snapshot_over_the_limit_is_refused() {
        assert!(check_snapshot_size(0, MAX_SNAPSHOT_BYTES).is_ok());
        assert!(check_snapshot_size(MAX_SNAPSHOT_BYTES, MAX_SNAPSHOT_BYTES).is_ok());
        let err = check_snapshot_size(MAX_SNAPSHOT_BYTES + 1, MAX_SNAPSHOT_BYTES).unwrap_err();
        assert!(err.contains("481") && err.contains("480"), "{err}");
    }

    #[test]
    fn a_snapshot_holds_what_a_load_takes_and_says_when_it_is_more() {
        // One limit for both, checked when it compiles (see MAX_SNAPSHOT_BYTES).
        assert!(check_snapshot_data(MAX_SNAPSHOT_DATA_BYTES, MAX_SNAPSHOT_DATA_BYTES).is_ok());
        let err =
            check_snapshot_data(MAX_SNAPSHOT_DATA_BYTES + 1, MAX_SNAPSHOT_DATA_BYTES).unwrap_err();
        assert!(
            err.contains("201 Mo de données") && err.contains("200 Mo"),
            "{err}"
        );

        // Just under a (small) limit: saved, and restored as it was; one byte more: refused.
        let files = vec![
            FileEntry::new("settings.json".into(), "{\"a\":\"é\"}".into()),
            FileEntry::new("boards/b1/board.json".into(), "{}".into()),
        ];
        let snapshot = snapshot_of(files, "PC".into(), SystemTime::UNIX_EPOCH);
        let bytes = snapshot.data_bytes();
        assert_eq!(bytes, "{\"a\":\"é\"}".len() as u64 + 2);
        assert!(check_snapshot_data(bytes, bytes).is_ok());
        assert!(check_snapshot_data(bytes, bytes - 1).is_err());
        let text = serde_json::to_string(&snapshot).unwrap();
        let back: SnapshotFile = serde_json::from_str(&text).unwrap();
        assert_eq!(back.files.len(), 2);
    }

    #[test]
    fn a_snapshot_is_read_packed_or_plain_and_never_past_the_limit() {
        let dir = std::env::temp_dir().join(format!("todoom-packed-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let text = format!(
            r#"{{"createdAt":"2026-12-31T10:00:00.000Z","files":{{"boards/b1/board.json":"{{\"name\":\"{}\"}}"}}}}"#,
            "é".repeat(5_000)
        );
        let (packed, plain) = (dir.join("s.json.gz"), dir.join("s.json"));
        fs::write(&packed, pack(&text).unwrap()).unwrap();
        fs::write(&plain, &text).unwrap();
        assert!(fs::metadata(&packed).unwrap().len() * 3 < text.len() as u64);
        // An old one, plain, is still accepted, and gives the same.
        assert_eq!(check_file(&packed).unwrap(), check_file(&plain).unwrap());
        assert_eq!(check_file(&plain).unwrap().files, 1);
        // Small on the disk, too big once unpacked.
        for path in [&packed, &plain] {
            assert_eq!(read_snapshot(path, text.len() as u64).unwrap(), text);
            assert!(read_snapshot(path, text.len() as u64 - 1).is_err());
        }
        fs::write(&packed, "not gzip").unwrap();
        assert!(check_file(&packed).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_dry_run_says_what_a_restore_would_do_or_why_it_would_refuse() {
        let dir = std::env::temp_dir().join(format!("todoom-dry-run-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("s.json");
        fs::write(
            &path,
            r#"{"createdAt":"2026-12-21T10:00:00.000Z","files":{"boards/b1/board.json":"{}","boards/b1/board (1).json":"{}"}}"#,
        )
        .unwrap();
        let ok = check_file(&path).unwrap();
        assert_eq!(ok.created_at.as_deref(), Some("2026-12-21T10:00:00.000Z"));
        assert_eq!((ok.files, ok.skipped.len()), (1, 1));
        fs::write(&path, r#"{"files":{"boards/b1/board.json":"{"}}"#).unwrap();
        assert!(check_file(&path).is_err());
        fs::write(&path, r#"{"files":{"../x.json":"{}"}}"#).unwrap();
        assert!(check_file(&path).is_err());
        fs::write(&path, "{").unwrap();
        assert!(check_file(&path).is_err());
        assert!(check_file(&dir.join("none.json")).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn snapshot_names_hold_no_path() {
        for ok in [
            "2026-11-22",
            "2026-11-22_09-30-00_manual",
            "2026-11-22_09-30-00_before-restore",
        ] {
            assert!(is_snapshot_name(ok), "{ok}");
        }
        for bad in ["", "..", "../x", "a/b", "a\\b", ".hidden", "C:", "x.json"] {
            assert!(!is_snapshot_name(bad), "{bad}");
        }
    }

    #[test]
    fn restoring_puts_the_files_back_and_removes_the_newer_ones() {
        let root = std::env::temp_dir().join(format!("todoom-restore-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("boards/b1/cards")).unwrap();
        fs::create_dir_all(root.join(".presence")).unwrap();
        fs::write(root.join("boards/b1/board.json"), "{ abîmé").unwrap();
        fs::write(root.join("boards/b1/cards/new.json"), r#"{"id":"new"}"#).unwrap();
        fs::write(root.join(".presence/PC.json"), r#"{"host":"PC"}"#).unwrap();
        fs::write(root.join("notes.json"), "{}").unwrap();
        let snapshot = SnapshotFile {
            files: HashMap::from([
                (
                    "boards/b1/board.json".to_string(),
                    r#"{"id":"b1"}"#.to_string(),
                ),
                (
                    "boards/b1/cards/old.json".to_string(),
                    r#"{"id":"old"}"#.to_string(),
                ),
            ]),
        };
        assert_eq!(
            restore_into(&root, &snapshot).unwrap(),
            Restored {
                written: 2,
                removed: 1,
                skipped: vec![]
            }
        );
        assert_eq!(
            fs::read_to_string(root.join("boards/b1/board.json")).unwrap(),
            r#"{"id":"b1"}"#
        );
        assert!(root.join("boards/b1/cards/old.json").exists());
        assert!(!root.join("boards/b1/cards/new.json").exists());
        // Not ours to remove: presence, and a file that isn't Todoom data.
        assert!(root.join(".presence/PC.json").exists());
        assert!(root.join("notes.json").exists());

        let evil = SnapshotFile {
            files: HashMap::from([("../outside.json".to_string(), "{}".to_string())]),
        };
        assert!(restore_into(&root, &evil).is_err());
        let damaged = SnapshotFile {
            files: HashMap::from([("settings.json".to_string(), "{ nope".to_string())]),
        };
        assert!(restore_into(&root, &damaged).is_err());
        assert!(
            root.join("boards/b1/cards/old.json").exists(),
            "a refused snapshot changes nothing"
        );
        // Cut short (a folder where a file goes), a restore removes nothing (TOD-150).
        fs::create_dir_all(root.join("boards/b1/cards/blocked.json")).unwrap();
        let cut = SnapshotFile {
            files: HashMap::from([("boards/b1/cards/blocked.json".to_string(), "{}".to_string())]),
        };
        assert!(restore_into(&root, &cut).is_err());
        assert!(root.join("boards/b1/cards/old.json").exists());
        assert!(root.join("boards/b1/board.json").exists());
        let _ = fs::remove_dir_all(&root);
    }

    /// The same cases as src/lib/snapshots.test.ts: a snapshot of the app is the command's
    /// and the other way round, and each restores it (TOD-253).
    #[test]
    fn a_snapshot_is_the_same_as_the_commands_and_restores() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../../src/lib/snapshot.cases.json")).unwrap();
        let folder = cases["folder"].as_array().unwrap().iter().map(|f| {
            let text = |key: &str| f[key].as_str().unwrap().to_string();
            FileEntry::new(text("path"), text("content"))
        });
        // 2026-11-22T08:00:00Z
        let at = SystemTime::UNIX_EPOCH + Duration::from_secs(1_795_334_400);
        let made = snapshot_of(folder.collect(), "PC".into(), at);
        assert_eq!(serde_json::to_value(&made).unwrap(), cases["snapshot"]);

        let root =
            std::env::temp_dir().join(format!("todoom-restore-cases-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let theirs: SnapshotFile = serde_json::from_value(cases["snapshot"].clone()).unwrap();
        let restored = restore_into(&root, &theirs).unwrap();
        assert_eq!((restored.written, restored.skipped.len()), (9, 0));
        for (rel, content) in &theirs.files {
            assert_eq!(&fs::read_to_string(root.join(rel)).unwrap(), content);
        }
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_file_with_an_unexpected_name_is_left_out_not_a_refusal() {
        let root = std::env::temp_dir().join(format!("todoom-restore-odd-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("boards/b1/cards")).unwrap();
        let snapshot = SnapshotFile {
            files: HashMap::from([
                (
                    "boards/b1/board.json".to_string(),
                    r#"{"id":"b1"}"#.to_string(),
                ),
                ("boards/b1/board (1).json".to_string(), "{}".to_string()),
                ("boards/b1/cards/c1 (1).json".to_string(), "{}".to_string()),
                ("boards/b1/archive/c1/x.json".to_string(), "{}".to_string()),
                (
                    "boards/b1/cards/c1.json".to_string(),
                    r#"{"id":"c1"}"#.to_string(),
                ),
            ]),
        };
        assert_eq!(
            restore_into(&root, &snapshot).unwrap(),
            Restored {
                written: 2,
                removed: 0,
                skipped: vec![
                    "boards/b1/archive/c1/x.json".to_string(),
                    "boards/b1/board (1).json".to_string(),
                    "boards/b1/cards/c1 (1).json".to_string(),
                ]
            }
        );
        assert!(root.join("boards/b1/cards/c1.json").exists());
        assert!(!root.join("boards/b1/board (1).json").exists());
        let _ = fs::remove_dir_all(&root);
    }
}
