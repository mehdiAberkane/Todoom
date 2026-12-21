//! The data folder's files: which paths the interface may write or remove (the
//! allow list), loading them all (cached, slow files in the background), and
//! writing or removing one, atomically, never over a file that couldn't be read.

use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

#[derive(Serialize)]
pub(crate) struct FileEntry {
    pub(crate) path: String,
    content: String,
}

impl FileEntry {
    pub(crate) fn into_parts(self) -> (String, String) {
        (self.path, self.content)
    }

    pub(crate) fn new(path: String, content: String) -> Self {
        Self { path, content }
    }
}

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

pub(crate) type FileCache = Arc<Mutex<HashMap<PathBuf, CachedFile>>>;

/// The files background readers are working on, possibly started by an earlier
/// load. `done` is notified each time one is finished, so a load waiting for its
/// files wakes up as soon as the last one is in the cache (TOD-95).
#[derive(Default)]
pub(crate) struct Reading {
    pub(crate) busy: Mutex<HashSet<PathBuf>>,
    pub(crate) done: Condvar,
}

/// A data file found in the folder, before it is read.
#[derive(Clone)]
pub(crate) struct Listed {
    pub(crate) path: PathBuf,
    pub(crate) rel: String,
    modified: SystemTime,
    pub(crate) len: u64,
}

impl Listed {
    pub(crate) fn len(&self) -> u64 {
        self.len
    }
}

/// The biggest data file read or written (MAX_DATA_FILE_BYTES in validate.ts): one
/// past it (a sync accident, a faulty script, a file renamed .json) is listed as
/// ignored, never read, sent to the page, copied into a snapshot, nor overwritten.
pub(crate) const MAX_DATA_FILE_BYTES: u64 = 5 * 1024 * 1024;

#[derive(Serialize)]
pub(crate) struct TooBig {
    path: String,
    size: u64,
}

/// What a load returns: the files read, and those not available yet.
#[derive(Serialize)]
pub(crate) struct Loaded {
    files: Vec<FileEntry>,
    /// Data files over MAX_DATA_FILE_BYTES: not read.
    #[serde(rename = "tooBig")]
    too_big: Vec<TooBig>,
    /// Still being read (Google Drive downloading an "online only" file) or unreadable for now;
    /// the UI shows what it has and loads again a moment later.
    pending: Vec<String>,
    /// Not UTF-8 text (a file saved as ANSI by a script): read, but never usable. Told to
    /// the user as ignored, and no longer pending for ever (TOD-219).
    #[serde(rename = "notUtf8")]
    not_utf8: Vec<String>,
    /// The state of every data file but the heartbeats (see is_heartbeat): the same
    /// revision means the same files, read or pending, with the same content.
    revision: String,
    /// Nothing but heartbeats changed since the revision the page asked from: `files`
    /// then holds the heartbeats only, the page keeps the rest as it was.
    unchanged: bool,
}

impl Loaded {
    /// The files, when none is still being read.
    pub(crate) fn whole(self) -> Option<Vec<FileEntry>> {
        self.pending.is_empty().then_some(self.files)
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

/// Hashes what the files are, not what they hold: a file's content changes only with
/// its size or modification time, the same rule as the cache (is_fresh).
fn revision_of(
    root: &Path,
    listed: &[Listed],
    too_big: &[TooBig],
    cache: &HashMap<PathBuf, CachedFile>,
) -> String {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut state: Vec<(&str, u128, u64, bool)> = listed
        .iter()
        .filter(|l| !is_heartbeat(&l.rel))
        .map(|l| {
            let at = l
                .modified
                .duration_since(SystemTime::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            (l.rel.as_str(), at, l.len, is_fresh(l, cache))
        })
        .collect();
    state.sort();
    let mut big: Vec<(&str, u64)> = too_big
        .iter()
        .filter(|b| !is_heartbeat(&b.path))
        .map(|b| (b.path.as_str(), b.size))
        .collect();
    big.sort();
    let mut h = DefaultHasher::new();
    root.hash(&mut h);
    state.hash(&mut h);
    big.hash(&mut h);
    format!("{:016x}", h.finish())
}

/// A load answers with what it has after this long, instead of waiting for the slowest file.
pub(crate) const LOAD_DEADLINE: Duration = Duration::from_secs(15);
/// Files read at once: Google Drive downloads "online only" files one per read.
const READERS: usize = 8;

/// The most a load takes, far above any real folder: past it, it is refused with a
/// message rather than filling the memory, or showing part of the data (TOD-189).
pub(crate) const MAX_DATA_FILES: usize = 100_000;
pub(crate) const MAX_TOTAL_BYTES: u64 = 500 * 1024 * 1024;

/// A folder that can hold Todoom's files: the others are not entered, whatever they
/// hold. Ids are not checked here: a board folder with a wrong name is told to the
/// user as ignored. The archive and the conflict copies put away are entered only
/// when the listing starts there (archive.rs).
fn is_data_dir(rel: &str) -> bool {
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
fn is_data_file(rel: &str) -> bool {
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

/// Todoom's JSON files under `dir`, from their metadata only: listing is fast even
/// when Google Drive hasn't downloaded the files yet. A board's archive is left
/// out (read only when asked, see archive.rs), and its conflict copies put away.
pub(crate) fn list(root: &Path, dir: &Path, out: &mut Vec<Listed>) {
    list_up_to(root, dir, out, usize::MAX);
}

/// As list, stopped once over `max` files. A folder's subfolders are walked at the same
/// time by a few threads (TOD-248): there is one per card under comments/ and history/,
/// and each costs a round trip to the disk. The order is the same at every call.
pub(crate) fn list_up_to(root: &Path, dir: &Path, out: &mut Vec<Listed>, max: usize) {
    let found = AtomicUsize::new(out.len());
    let mut level = vec![dir.to_path_buf()];
    while !level.is_empty() && found.load(Ordering::Relaxed) <= max {
        let next = AtomicUsize::new(0);
        let work = || {
            let mut done = Vec::new();
            loop {
                let at = next.fetch_add(1, Ordering::Relaxed);
                let Some(folder) = level.get(at) else { break };
                if found.load(Ordering::Relaxed) > max {
                    break;
                }
                done.push((at, list_folder(root, folder, &found, max)));
            }
            done
        };
        let walkers = WALKERS.min(level.len());
        let mut done = if walkers < 2 {
            work()
        } else {
            std::thread::scope(|scope| {
                let threads: Vec<_> = (0..walkers).map(|_| scope.spawn(work)).collect();
                threads
                    .into_iter()
                    .flat_map(|t| t.join().unwrap_or_default())
                    .collect()
            })
        };
        done.sort_by_key(|(at, _)| *at);
        level = Vec::new();
        for (_, (files, folders)) in done {
            out.extend(files);
            level.extend(folders);
        }
    }
    // The threads may each have gone a little further.
    out.truncate(max.saturating_add(1));
}

/// How many folders are listed at the same time.
const WALKERS: usize = 8;

/// The data files right under `dir`, and its folders that may hold some. Stopped once
/// over `max` files `found` in all.
fn list_folder(
    root: &Path,
    dir: &Path,
    found: &AtomicUsize,
    max: usize,
) -> (Vec<Listed>, Vec<PathBuf>) {
    let (mut files, mut folders) = (Vec::new(), Vec::new());
    let Ok(entries) = fs::read_dir(dir) else {
        return (files, folders);
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        // A link could lead out of the data folder: neither followed nor read.
        if meta.file_type().is_symlink() {
            continue;
        }
        let Ok(rel) = path.strip_prefix(root) else {
            continue;
        };
        let rel = rel.to_string_lossy().replace('\\', "/");
        if meta.is_dir() {
            if is_data_dir(&rel) {
                folders.push(path);
            }
            continue;
        }
        if !path.extension().is_some_and(|e| e == "json") || !is_data_file(&rel) {
            continue;
        }
        let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        let over = found.fetch_add(1, Ordering::Relaxed) >= max;
        files.push(Listed {
            path,
            rel,
            modified,
            len: meta.len(),
        });
        if over {
            break;
        }
    }
    (files, folders)
}

/// Why a folder is too big to be loaded, if it is. Files too big to be read don't count.
fn over_limit(listed: &[Listed], max_files: usize, max_bytes: u64) -> Option<String> {
    let bytes: u64 = listed
        .iter()
        .map(|l| l.len)
        .filter(|len| *len <= MAX_DATA_FILE_BYTES)
        .sum();
    if listed.len() <= max_files && bytes <= max_bytes {
        return None;
    }
    let (mb, max_mb) = (bytes / 1024 / 1024, max_bytes / 1024 / 1024);
    Some(if listed.len() > max_files {
        tr(
            format!(
                "Dossier de données trop gros : plus de {max_files} fichiers dans « boards ». Rien n'est chargé ni modifié : retire ce qui n'est pas à Todoom."
            ),
            format!(
                "Data folder too big: more than {max_files} files in « boards ». Nothing is loaded or changed: take out what isn't Todoom's."
            ),
        )
    } else {
        tr(
            format!(
                "Dossier de données trop gros : {mb} Mo de fichiers JSON dans « boards » (au plus {max_mb}). Rien n'est chargé ni modifié : retire ce qui n'est pas à Todoom."
            ),
            format!(
                "Data folder too big: {mb} MB of JSON files in « boards » (at most {max_mb}). Nothing is loaded or changed: take out what isn't Todoom's."
            ),
        )
    })
}

/// « <id> (n) » for « <id> (n).json »: a Google Drive conflict copy of a card.
fn conflict_stem(name: &str) -> Option<&str> {
    let stem = name.strip_suffix(".json")?;
    let (id, number) = stem.strip_suffix(')')?.split_once(" (")?;
    (is_id(id) && (1..=4).contains(&number.len()) && number.bytes().all(|b| b.is_ascii_digit()))
        .then_some(stem)
}

/// A conflict copy's stem (« board (1) »), when its name before « (n) » is one of `stems` (any id when empty).
fn copy_stem<'a>(name: &'a str, stems: &[&str]) -> Option<&'a str> {
    conflict_stem(name).filter(|stem| {
        let id = stem.split_once(" (").map_or("", |(id, _)| id);
        stems.is_empty() || stems.contains(&id)
    })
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

pub(crate) fn is_fresh(l: &Listed, cache: &HashMap<PathBuf, CachedFile>) -> bool {
    cache
        .get(&l.path)
        .is_some_and(|c| c.modified == l.modified && c.len == l.len)
}

/// Reads files on background threads, into the cache. The caller has put them in `busy`.
fn start_readers(
    queue: Vec<Listed>,
    cache: &FileCache,
    reading: &Arc<Reading>,
    read: fn(&Path) -> std::io::Result<String>,
) {
    let workers = READERS.min(queue.len());
    let queue = Arc::new(Mutex::new(queue));
    for _ in 0..workers {
        let (queue, cache, reading) = (queue.clone(), cache.clone(), reading.clone());
        thread::spawn(move || {
            loop {
                let Some(l) = queue.lock().unwrap().pop() else {
                    break;
                };
                match read(&l.path) {
                    Ok(content) => {
                        cache.lock().unwrap().insert(
                            l.path.clone(),
                            CachedFile {
                                modified: l.modified,
                                len: l.len,
                                content,
                            },
                        );
                    }
                    // Not UTF-8: the same answer at every read. Kept as such until the file
                    // changes, instead of staying « pending » and stopping the automations.
                    Err(e) if e.kind() == std::io::ErrorKind::InvalidData => {
                        log::warn!("{} ignoré : ce n'est pas du texte UTF-8", l.rel);
                        cache.lock().unwrap().insert(
                            l.path.clone(),
                            CachedFile {
                                modified: l.modified,
                                len: l.len,
                                content: NOT_UTF8.to_string(),
                            },
                        );
                    }
                    Err(e) => log::warn!("lecture impossible de {} : {e}", l.rel),
                }
                // Removed after the cache is filled, and under the lock the waiting load
                // checks both with: it cannot miss this notification.
                reading.busy.lock().unwrap().remove(&l.path);
                reading.done.notify_all();
            }
        });
    }
}

/// Lists the data files and reads those that changed since the last load (the
/// rest comes from the cache: on Google Drive a listing costs ~30 ms while
/// reading every file costs seconds). Reads run in parallel on background
/// threads; after `deadline` the load answers with what it has, and the files
/// still being read are listed as pending. Those threads go on and fill the
/// cache, so the next load finds them ready.
// The app loads with load_files_since; this is the full load the tests ask for.
#[cfg(test)]
pub(crate) fn load_files(
    root: &Path,
    cache: &FileCache,
    reading: &Arc<Reading>,
    deadline: Duration,
    read: fn(&Path) -> std::io::Result<String>,
) -> Loaded {
    load_files_since(root, cache, reading, deadline, read, None).unwrap()
}

/// As load_files, for a page that has the data of revision `since`: when nothing
/// but heartbeats changed since, only the heartbeats are sent (`unchanged`), and
/// only they are copied out of the cache (TOD-91: the other files' content was
/// copied, then thrown away, at every load where nothing had changed).
pub(crate) fn load_files_since(
    root: &Path,
    cache: &FileCache,
    reading: &Arc<Reading>,
    deadline: Duration,
    read: fn(&Path) -> std::io::Result<String>,
    since: Option<&str>,
) -> Result<Loaded, String> {
    let started = Instant::now();
    let mut listed = Vec::new();
    list_up_to(root, root, &mut listed, MAX_DATA_FILES);
    let listing = started.elapsed().as_millis();
    if let Some(why) = over_limit(&listed, MAX_DATA_FILES, MAX_TOTAL_BYTES) {
        log::error!("{why}");
        return Err(why);
    }
    // Too big: decided from the metadata, before any read.
    let (listed, big): (Vec<Listed>, Vec<Listed>) = listed
        .into_iter()
        .partition(|l| l.len <= MAX_DATA_FILE_BYTES);
    let too_big: Vec<TooBig> = big
        .into_iter()
        .map(|l| {
            log::warn!(
                "{} ignoré : {} octets, plus que {MAX_DATA_FILE_BYTES}",
                l.rel,
                l.len
            );
            TooBig {
                path: l.rel,
                size: l.len,
            }
        })
        .collect();
    {
        let seen: HashSet<&PathBuf> = listed.iter().map(|l| &l.path).collect();
        cache.lock().unwrap().retain(|p, _| seen.contains(p));
    }
    let todo: Vec<Listed> = {
        let cached = cache.lock().unwrap();
        listed
            .iter()
            .filter(|l| !is_fresh(l, &cached))
            .cloned()
            .collect()
    };
    // Files an earlier load is still reading aren't read twice: their reader will fill the cache.
    let (mine, mut theirs): (Vec<Listed>, Vec<Listed>) = {
        let mut busy = reading.busy.lock().unwrap();
        todo.iter()
            .cloned()
            .partition(|l| busy.insert(l.path.clone()))
    };
    start_readers(mine, cache, reading, read);
    // Waits for the files to read, until the deadline, or until no reader works on them any more.
    // Woken by each reader that finishes, not on a timer: no delay after the last file.
    if !todo.is_empty() {
        let mut busy = reading.busy.lock().unwrap();
        loop {
            let missing = {
                let cached = cache.lock().unwrap();
                todo.iter().filter(|l| !is_fresh(l, &cached)).count()
            };
            let working = todo.iter().any(|l| busy.contains(&l.path));
            let elapsed = started.elapsed();
            if missing == 0 || elapsed >= deadline {
                break;
            }
            // An earlier load's reader is done with a file, and what it left isn't this version:
            // the file changed meanwhile, or the cache was emptied. Read here, once (TOD-196).
            let (left, still): (Vec<Listed>, Vec<Listed>) = {
                let cached = cache.lock().unwrap();
                theirs
                    .into_iter()
                    .filter(|l| !is_fresh(l, &cached))
                    .partition(|l| !busy.contains(&l.path))
            };
            theirs = still;
            if !left.is_empty() {
                busy.extend(left.iter().map(|l| l.path.clone()));
                start_readers(left, cache, reading, read);
            } else if !working {
                break;
            }
            busy = reading
                .done
                .wait_timeout(busy, deadline - elapsed)
                .unwrap()
                .0;
        }
    }

    let cached = cache.lock().unwrap();
    // Counted on `todo` itself: the cache may have been emptied meanwhile (another
    // folder, a snapshot restored), so more files can be pending than were to read.
    let read_now = todo.iter().filter(|l| is_fresh(l, &cached)).count();
    let revision = revision_of(root, &listed, &too_big, &cached);
    let unchanged = since == Some(revision.as_str());
    let (mut files, mut pending, mut not_utf8) = (Vec::new(), Vec::new(), Vec::new());
    for l in &listed {
        match cached.get(&l.path) {
            Some(c) if is_fresh(l, &cached) && c.content == NOT_UTF8 => {
                not_utf8.push(l.rel.clone())
            }
            Some(c) if is_fresh(l, &cached) => {
                // Unchanged: the page keeps what it has, only the heartbeats go.
                if !unchanged || is_heartbeat(&l.rel) {
                    files.push(FileEntry {
                        path: l.rel.clone(),
                        content: c.content.clone(),
                    });
                }
            }
            _ => pending.push(l.rel.clone()),
        }
    }
    let ms = started.elapsed().as_millis();
    if todo.is_empty() {
        // Said in the log only when it takes long (TOD-248): this load runs every two minutes.
        let level = if ms >= SLOW_LOAD_MS {
            log::Level::Info
        } else {
            log::Level::Debug
        };
        log::log!(
            level,
            "chargement : {} fichiers, tous depuis le cache, en {ms} ms (listage {listing} ms)",
            listed.len()
        );
    } else {
        log::info!(
            "chargement : {} fichiers en {ms} ms (listage {listing} ms, {} lus, {} depuis le cache, {} en attente)",
            listed.len(),
            read_now,
            listed.len() - todo.len(),
            pending.len()
        );
        if !pending.is_empty() {
            let mut by_board: HashMap<&str, usize> = HashMap::new();
            for rel in &pending {
                *by_board
                    .entry(rel.split('/').take(2).last().unwrap_or(rel))
                    .or_default() += 1;
            }
            for (board, n) in by_board {
                log::info!(
                    "  en attente : {n} fichier(s) dans {board} (Google Drive les télécharge peut-être)"
                );
            }
        }
    }
    Ok(Loaded {
        files,
        too_big,
        pending,
        not_utf8,
        revision,
        unchanged,
    })
}

/// A load with nothing to read that takes longer is said in the log.
const SLOW_LOAD_MS: u128 = 300;

/// What the cache keeps for a file that isn't UTF-8 text: never valid JSON, never sent as content.
const NOT_UTF8: &str = "\u{0}todoom: not UTF-8";

pub(crate) fn read_file(path: &Path) -> std::io::Result<String> {
    fs::read_to_string(path)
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
pub(crate) fn write_atomic(target: &Path, content: &str) -> Result<(), String> {
    let tmp = target.with_extension("json.tmp");
    write_new(&tmp, content.as_bytes()).map_err(|e| e.to_string())?;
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
    use std::sync::LazyLock;
    use std::sync::atomic::{AtomicUsize, Ordering};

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
    fn a_data_file_too_big_is_listed_never_read_nor_overwritten() {
        let root = std::env::temp_dir().join(format!("todoom-big-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("boards/b1/cards")).unwrap();
        fs::write(root.join("boards/b1/board.json"), r#"{"id":"b1"}"#).unwrap();
        let big = root.join("boards/b1/cards/huge.json");
        let file = fs::File::create(&big).unwrap();
        file.set_len(MAX_DATA_FILE_BYTES + 1).unwrap();
        drop(file);
        fn read(p: &Path) -> std::io::Result<String> {
            assert!(
                !p.ends_with("huge.json"),
                "a file over the limit must not be read"
            );
            fs::read_to_string(p)
        }
        let cache: FileCache = Default::default();
        let loaded = load_files(
            &root,
            &cache,
            &Default::default(),
            Duration::from_secs(5),
            read,
        );
        assert_eq!(loaded.files.len(), 1);
        assert_eq!(loaded.too_big.len(), 1);
        assert_eq!(loaded.too_big[0].path, "boards/b1/cards/huge.json");
        assert_eq!(loaded.too_big[0].size, MAX_DATA_FILE_BYTES + 1);
        assert!(refuse_unreadable(&big, "boards/b1/cards/huge.json").is_err());
        let _ = fs::remove_dir_all(&root);
    }

    fn load_rev(root: &Path, cache: &FileCache) -> Loaded {
        load_since(root, cache, None)
    }

    fn load_since(root: &Path, cache: &FileCache, since: Option<&str>) -> Loaded {
        load_files_since(
            root,
            cache,
            &Default::default(),
            Duration::from_secs(5),
            read_file,
            since,
        )
        .unwrap()
    }

    #[test]
    fn only_the_folders_of_todoom_are_entered() {
        let root = std::env::temp_dir().join(format!("todoom-known-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let known = [
            "settings.json",
            "settings (1).json",
            ".presence/PC.json",
            "boards/b1/board.json",
            "boards/b1/board (1).json",
            "boards/b1/info.json",
            "boards/b1/cards/c1.json",
            "boards/b1/cards/c1 (1).json",
            // Not a card's name: told as ignored.
            "boards/b1/cards/ma carte.json",
            "boards/b1/comments/c1/m1.json",
            "boards/b1/history/c1/PC.json",
            "boards/b1/attachments/c1/a1.json",
            "boards/b1/agents/PC-agent.json",
            // A folder Drive renamed: told as ignored too.
            "boards/b1 (1)/board.json",
        ];
        let foreign = [
            "package.json",
            "node_modules/x/package.json",
            "lecture/x.json",
            "boards/x.json",
            "boards/b1/other.json",
            "boards/b1/site/data/x.json",
            "boards/b1/cards/deep/x.json",
            "boards/b1/comments/x.json",
            "boards/b1/comments/c1/deep/x.json",
            "boards/b1/archive/c1/card.json",
            "boards/b1/conflicts/c1 (1) 5.json",
        ];
        for rel in known.iter().chain(&foreign) {
            let path = root.join(rel);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "{}").unwrap();
        }
        let mut listed = Vec::new();
        list(&root, &root, &mut listed);
        let mut found: Vec<&str> = listed.iter().map(|l| l.rel.as_str()).collect();
        found.sort();
        let mut expected = known.to_vec();
        expected.sort();
        assert_eq!(found, expected);

        // Over a limit: said, with nothing read. The walk itself stops.
        assert!(over_limit(&listed, 14, 28).is_none());
        assert!(over_limit(&listed, 13, 28).is_some());
        assert!(over_limit(&listed, 14, 27).is_some());
        let mut some = Vec::new();
        list_up_to(&root, &root, &mut some, 3);
        assert_eq!(some.len(), 4);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn many_folders_are_listed_in_the_same_order_each_time() {
        let root = std::env::temp_dir().join(format!("todoom-walk-many-{}", std::process::id()));
        for b in 0..3 {
            for c in 0..40 {
                let dir = root.join(format!("boards/b{b}/comments/c{c}"));
                fs::create_dir_all(&dir).unwrap();
                fs::write(dir.join("one.json"), "{}").unwrap();
                fs::write(dir.join("two.json"), "{}").unwrap();
            }
            fs::write(root.join(format!("boards/b{b}/board.json")), "{}").unwrap();
        }
        let listed = |max| {
            let mut out = Vec::new();
            list_up_to(&root, &root, &mut out, max);
            out.into_iter().map(|l| l.rel).collect::<Vec<_>>()
        };
        let all = listed(usize::MAX);
        assert_eq!(all.len(), 3 * 81);
        assert_eq!(all.iter().collect::<HashSet<_>>().len(), all.len());
        assert_eq!(all, listed(usize::MAX));
        // Over the limit, the walk stops.
        assert_eq!(listed(10).len(), 11);
        fs::remove_dir_all(&root).unwrap();
    }

    /// How long listing a real folder takes: `TODOOM_MEASURE=<folder> cargo test
    /// listing_time -- --ignored --nocapture`. Reads its metadata only.
    #[test]
    #[ignore]
    fn listing_time() {
        let root = PathBuf::from(std::env::var("TODOOM_MEASURE").expect("TODOOM_MEASURE"));
        for _ in 0..8 {
            let start = Instant::now();
            let mut out = Vec::new();
            list(&root, &root, &mut out);
            println!("{} fichiers en {:?}", out.len(), start.elapsed());
        }
    }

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

    #[test]
    fn the_revision_changes_with_the_data_files_only() {
        let root = std::env::temp_dir().join(format!("todoom-rev-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("boards/b1/cards")).unwrap();
        fs::create_dir_all(root.join("boards/b1/agents")).unwrap();
        fs::create_dir_all(root.join(".presence")).unwrap();
        fs::write(root.join("boards/b1/board.json"), r#"{"id":"b1"}"#).unwrap();
        fs::write(root.join("boards/b1/cards/c1.json"), r#"{"id":"c1"}"#).unwrap();
        fs::write(root.join(".presence/PC.json"), r#"{"at":1}"#).unwrap();
        let cache: FileCache = Default::default();
        let first = load_rev(&root, &cache).revision;
        assert_eq!(load_rev(&root, &cache).revision, first, "nothing changed");

        // Heartbeats: rewritten every minute, not a change of the data.
        fs::write(root.join(".presence/PC.json"), r#"{"at":22}"#).unwrap();
        fs::write(
            root.join("boards/b1/agents/PC-agent.json"),
            r#"{"state":"idle"}"#,
        )
        .unwrap();
        assert_eq!(
            load_rev(&root, &cache).revision,
            first,
            "a heartbeat is not a change"
        );

        let mut seen = vec![first];
        let mut changed = |what: &str| {
            let rev = load_rev(&root, &cache).revision;
            assert!(!seen.contains(&rev), "{what} did not change the revision");
            seen.push(rev);
        };
        fs::write(root.join("boards/b1/cards/c2.json"), r#"{"id":"c2"}"#).unwrap();
        changed("an added file");
        fs::write(
            root.join("boards/b1/cards/c1.json"),
            r#"{"id":"c1","title":"x"}"#,
        )
        .unwrap();
        changed("a modified file");
        fs::remove_file(root.join("boards/b1/cards/c2.json")).unwrap();
        changed("a removed file");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_pending_file_that_arrives_changes_the_revision() {
        fn failing(path: &Path) -> std::io::Result<String> {
            if path.ends_with("late.json") {
                return Err(std::io::Error::other("pas encore là"));
            }
            read_file(path)
        }
        let root = std::env::temp_dir().join(format!("todoom-rev-late-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("boards/b1/cards")).unwrap();
        fs::write(root.join("boards/b1/board.json"), r#"{"id":"b1"}"#).unwrap();
        fs::write(root.join("boards/b1/cards/late.json"), r#"{"id":"late"}"#).unwrap();
        let cache: FileCache = Default::default();
        let reading = Default::default();
        let before = load_files(&root, &cache, &reading, Duration::from_secs(5), failing);
        assert_eq!(before.pending, ["boards/b1/cards/late.json"]);
        let after = load_files(&root, &cache, &reading, Duration::from_secs(5), read_file);
        assert!(after.pending.is_empty());
        assert_ne!(before.revision, after.revision);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn at_the_same_revision_only_the_heartbeats_are_sent() {
        let root = std::env::temp_dir().join(format!("todoom-rev-same-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("boards/b1/agents")).unwrap();
        fs::create_dir_all(root.join(".presence")).unwrap();
        fs::write(root.join("boards/b1/board.json"), r#"{"id":"b1"}"#).unwrap();
        fs::write(root.join("boards/b1/agents/PC-agent.json"), "{}").unwrap();
        fs::write(root.join(".presence/PC.json"), "{}").unwrap();
        let cache: FileCache = Default::default();
        let rev = load_rev(&root, &cache).revision;

        let full = load_since(&root, &cache, None);
        assert!(!full.unchanged);
        assert_eq!(full.files.len(), 3);
        let other = load_since(&root, &cache, Some("0000"));
        assert!(!other.unchanged);
        assert_eq!(other.files.len(), 3);

        let same = load_since(&root, &cache, Some(&rev));
        assert!(same.unchanged);
        assert_eq!(same.revision, rev);
        let mut paths: Vec<&str> = same.files.iter().map(|f| f.path.as_str()).collect();
        paths.sort();
        assert_eq!(
            paths,
            [".presence/PC.json", "boards/b1/agents/PC-agent.json"]
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn at_the_same_revision_a_file_still_pending_is_still_said_pending() {
        // TOD-91: an unchanged load copies only the heartbeats, and still lists the
        // files Drive hasn't given yet, as the full load did.
        fn late(path: &Path) -> std::io::Result<String> {
            if path.ends_with("late.json") {
                return Err(std::io::Error::other("pas encore là"));
            }
            read_file(path)
        }
        let root = std::env::temp_dir().join(format!("todoom-rev-pending-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("boards/b1/cards")).unwrap();
        fs::create_dir_all(root.join(".presence")).unwrap();
        fs::write(root.join("boards/b1/board.json"), r#"{"id":"b1"}"#).unwrap();
        fs::write(root.join("boards/b1/cards/late.json"), "{}").unwrap();
        fs::write(root.join(".presence/PC.json"), "{}").unwrap();
        let (cache, reading): (FileCache, Arc<Reading>) = Default::default();
        let deadline = Duration::from_secs(5);
        let first = load_files_since(&root, &cache, &reading, deadline, late, None).unwrap();
        assert_eq!(first.pending, ["boards/b1/cards/late.json"]);
        assert_eq!(first.files.len(), 2);
        let same = load_files_since(
            &root,
            &cache,
            &reading,
            deadline,
            late,
            Some(&first.revision),
        )
        .unwrap();
        assert!(same.unchanged);
        assert_eq!(same.pending, ["boards/b1/cards/late.json"]);
        let paths: Vec<&str> = same.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, [".presence/PC.json"]);
        let _ = fs::remove_dir_all(&root);
    }

    fn load(root: &Path, cache: &FileCache) -> Vec<(String, String)> {
        let loaded = load_files(
            root,
            cache,
            &Default::default(),
            Duration::from_secs(10),
            read_file,
        );
        assert!(loaded.pending.is_empty(), "{:?}", loaded.pending);
        let mut files: Vec<_> = loaded
            .files
            .into_iter()
            .map(|f| (f.path, f.content))
            .collect();
        files.sort();
        files
    }

    #[test]
    fn the_load_answers_as_soon_as_the_last_file_is_read() {
        // Waiting by steps of 40 ms (before TOD-95), a load that had any file to read
        // answered late. How it waits is checked, not how long it takes: a limit in
        // milliseconds fails on a slow machine (TOD-197).
        let root = std::env::temp_dir().join(format!("todoom-wake-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("boards/b1/cards")).unwrap();
        fs::write(root.join("boards/b1/cards/c.json"), "card").unwrap();
        let mut listed = Vec::new();
        list(&root, &root, &mut listed);
        let card = listed.pop().unwrap();
        let long = Duration::from_secs(20);

        // The test plays an earlier load's reader: it fills the cache without a word, then
        // says it is done. A load that looks by itself now and then answers before that.
        let waits_to_be_told = || {
            let (cache, reading): (FileCache, Arc<Reading>) = Default::default();
            reading.busy.lock().unwrap().insert(card.path.clone());
            let load = thread::spawn({
                let (root, cache, reading) = (root.clone(), cache.clone(), reading.clone());
                move || {
                    let started = Instant::now();
                    let loaded = load_files(&root, &cache, &reading, long, read_file);
                    (loaded, started.elapsed())
                }
            });
            thread::sleep(Duration::from_millis(100));
            cache.lock().unwrap().insert(
                card.path.clone(),
                CachedFile {
                    modified: card.modified,
                    len: card.len,
                    content: "card".into(),
                },
            );
            thread::sleep(Duration::from_millis(200));
            let waited = !load.is_finished();
            reading.busy.lock().unwrap().remove(&card.path);
            reading.done.notify_all();
            let (loaded, took) = load.join().unwrap();
            assert!(loaded.pending.is_empty(), "{:?}", loaded.pending);
            assert!(took < long / 2, "told, yet answered after {took:?}");
            waited
        };
        // One try is enough, unless the machine is so slow that the load had not begun
        // to wait when the cache was filled: it then rightly answers at once.
        assert!(
            (0..10).any(|_| waits_to_be_told()),
            "answered before being told the file was read"
        );

        // And its own readers do tell it: else it would wait until the deadline.
        fn slowly(path: &Path) -> std::io::Result<String> {
            thread::sleep(Duration::from_millis(100));
            read_file(path)
        }
        let started = Instant::now();
        let loaded = load_files(
            &root,
            &Default::default(),
            &Default::default(),
            long,
            slowly,
        );
        let took = started.elapsed();
        assert!(loaded.pending.is_empty(), "{:?}", loaded.pending);
        assert!(took < long / 2, "never told, answered after {took:?}");
        fs::remove_dir_all(&root).unwrap();
    }

    /// A folder with one card, and a load that gave up on it: its reader is still at work.
    fn left_reading(
        name: &str,
        read: fn(&Path) -> std::io::Result<String>,
    ) -> (PathBuf, PathBuf, FileCache, Arc<Reading>) {
        let root = std::env::temp_dir().join(format!("todoom-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let card = root.join("boards/b1/cards/c.json");
        fs::create_dir_all(card.parent().unwrap()).unwrap();
        fs::write(&card, "old").unwrap();
        let (cache, reading): (FileCache, Arc<Reading>) = Default::default();
        let first = load_files(&root, &cache, &reading, Duration::ZERO, read);
        assert_eq!(first.pending, ["boards/b1/cards/c.json"]);
        (root, card, cache, reading)
    }

    #[test]
    fn a_file_changed_while_an_earlier_load_reads_it_is_read_again() {
        // TOD-196: the earlier reader brings the old version only; nobody read the new
        // one, and the load said it was pending.
        fn slow(path: &Path) -> std::io::Result<String> {
            let content = read_file(path);
            thread::sleep(Duration::from_millis(300));
            content
        }
        let (root, card, cache, reading) = left_reading("changed-while-read", slow);
        fs::write(&card, "a newer one").unwrap();
        let loaded = load_files(&root, &cache, &reading, Duration::from_secs(10), slow);
        assert!(loaded.pending.is_empty(), "{:?}", loaded.pending);
        assert_eq!(loaded.files[0].content, "a newer one");
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_file_no_reader_manages_to_read_is_read_again_only_once() {
        static READS: AtomicUsize = AtomicUsize::new(0);
        fn failing(_: &Path) -> std::io::Result<String> {
            READS.fetch_add(1, Ordering::SeqCst);
            thread::sleep(Duration::from_millis(300));
            Err(std::io::Error::other("pas encore là"))
        }
        let (root, _, cache, reading) = left_reading("failing-reader", failing);
        let loaded = load_files(&root, &cache, &reading, Duration::from_secs(10), failing);
        assert_eq!(loaded.pending, ["boards/b1/cards/c.json"]);
        assert_eq!(READS.load(Ordering::SeqCst), 2);
        assert!(reading.busy.lock().unwrap().is_empty());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_cache_emptied_during_a_load_does_not_break_the_count() {
        static CACHE: LazyLock<FileCache> = LazyLock::new(Default::default);
        fn emptying(path: &Path) -> std::io::Result<String> {
            if path.ends_with("slow.json") {
                CACHE.lock().unwrap().clear();
                return Err(std::io::Error::other("pas encore là"));
            }
            read_file(path)
        }
        // As in the app: the counts are only computed when the summary is logged.
        log::set_max_level(log::LevelFilter::Info);
        let root = std::env::temp_dir().join(format!("todoom-emptied-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let cards = root.join("boards/b1/cards");
        fs::create_dir_all(&cards).unwrap();
        fs::write(root.join("boards/b1/board.json"), "board").unwrap();
        for i in 0..5 {
            fs::write(cards.join(format!("c{i}.json")), "card").unwrap();
        }
        let reading: Arc<Reading> = Default::default();
        // The load answers as soon as they are read.
        let long = Duration::from_secs(60);
        let first = load_files(&root, &CACHE, &reading, long, emptying);
        assert_eq!(first.files.len(), 6);

        // One file to read; while it is, the cache is emptied (another folder chosen).
        fs::write(cards.join("slow.json"), "s").unwrap();
        // More pending (7) than there were to read (1): answers without panicking.
        let loaded = load_files(&root, &CACHE, &reading, long, emptying);
        assert_eq!(loaded.pending.len(), 7);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn what_the_app_writes_or_removes_is_read_again() {
        let root = std::env::temp_dir().join(format!("todoom-forget-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("boards/b1/cards")).unwrap();
        fs::write(root.join("boards/b1/board.json"), r#"{"id":"b1"}"#).unwrap();
        let card = root.join("boards/b1/cards/c1.json");
        fs::write(&card, r#"{"id":"c1","t":"a"}"#).unwrap();
        let cache: FileCache = Default::default();
        load(&root, &cache);
        let modified = fs::metadata(&card).unwrap().modified().unwrap();

        // Same length, and the same date as before (a drive's time step): only
        // dropping the cache shows the new content.
        let target = prepare_write(&root, "boards/b1/cards/c1.json").unwrap();
        write_data(&cache, &target, r#"{"id":"c1","t":"b"}"#).unwrap();
        fs::File::options()
            .write(true)
            .open(&card)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        assert!(load(&root, &cache).contains(&(
            "boards/b1/cards/c1.json".to_string(),
            r#"{"id":"c1","t":"b"}"#.to_string()
        )));

        // A removed folder: nothing of it stays in the cache.
        let folder = prepare_remove(&root, "boards/b1").unwrap();
        remove_data(&cache, &folder).unwrap();
        assert!(cache.lock().unwrap().is_empty());
        fs::remove_dir_all(&root).unwrap();
    }

    /// Readers of the files named « slow… » stop here until the test lets them go: what is
    /// slow is decided by the test, not by how fast the machine is (TOD-243).
    struct Gate {
        /// How many readers stand at the gate, and whether it is open.
        state: Mutex<(usize, bool)>,
        moved: Condvar,
    }

    impl Gate {
        fn pass(&self) {
            let mut state = self.state.lock().unwrap();
            state.0 += 1;
            self.moved.notify_all();
            while !state.1 {
                state = self.moved.wait(state).unwrap();
            }
        }

        fn wait_for(&self, readers: usize) {
            let mut state = self.state.lock().unwrap();
            while state.0 < readers {
                state = self.moved.wait(state).unwrap();
            }
        }

        fn open(&self) {
            self.state.lock().unwrap().1 = true;
            self.moved.notify_all();
        }
    }

    /// Waits until only `left` files are still being read in the background.
    fn until_reading(reading: &Reading, left: usize) {
        let mut busy = reading.busy.lock().unwrap();
        while busy.len() > left {
            busy = reading.done.wait(busy).unwrap();
        }
    }

    #[test]
    fn slow_files_are_pending_then_ready_without_blocking_the_rest() {
        static GATE: Gate = Gate {
            state: Mutex::new((0, false)),
            moved: Condvar::new(),
        };
        fn gated(path: &Path) -> std::io::Result<String> {
            if path
                .file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with("slow"))
            {
                GATE.pass();
            }
            read_file(path)
        }
        let root = std::env::temp_dir().join(format!("todoom-slow-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let cards = root.join("boards/b1/cards");
        fs::create_dir_all(&cards).unwrap();
        fs::write(root.join("boards/b1/board.json"), "board").unwrap();
        for i in 0..20 {
            fs::write(cards.join(format!("c{i}.json")), "card").unwrap();
        }
        fs::write(cards.join("slow1.json"), "s1").unwrap();
        fs::write(cards.join("slow2.json"), "s2").unwrap();
        let (cache, reading): (FileCache, Arc<Reading>) = Default::default();
        // No time given: a load starts the readers and answers with what is there.
        let load = || load_files(&root, &cache, &reading, Duration::ZERO, gated);

        // The slow files are held: the load answers all the same, and the others get read.
        load();
        until_reading(&reading, 2);
        let first = load();
        assert_eq!(first.files.len(), 21);
        let mut pending = first.pending.clone();
        pending.sort();
        assert_eq!(
            pending,
            ["boards/b1/cards/slow1.json", "boards/b1/cards/slow2.json"]
        );

        // Read in parallel in the background: the second one doesn't wait for the first.
        GATE.wait_for(2);
        GATE.open();
        until_reading(&reading, 0);
        let second = load();
        assert!(second.pending.is_empty(), "{:?}", second.pending);
        assert_eq!(second.files.len(), 23);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn an_unreadable_file_is_pending_and_the_load_does_not_wait_for_it() {
        fn failing_read(path: &Path) -> std::io::Result<String> {
            if path
                .file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with("broken"))
            {
                return Err(std::io::Error::other("Drive a refusé"));
            }
            read_file(path)
        }
        let root = std::env::temp_dir().join(format!("todoom-broken-{}", std::process::id()));
        fs::create_dir_all(root.join("boards/b1/cards")).unwrap();
        fs::write(root.join("boards/b1/board.json"), "board").unwrap();
        fs::write(root.join("boards/b1/cards/broken.json"), "x").unwrap();
        let started = Instant::now();
        let loaded = load_files(
            &root,
            &Default::default(),
            &Default::default(),
            Duration::from_secs(60),
            failing_read,
        );
        assert!(started.elapsed() < Duration::from_secs(30));
        assert_eq!(loaded.pending, ["boards/b1/cards/broken.json"]);
        assert_eq!(loaded.files.len(), 1);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn only_todoom_data_files_can_be_written_or_removed() {
        for ok in [
            "settings.json",
            ".presence/PC-Main.json",
            "boards/mw0abc/board.json",
            "boards/mw0abc/info.json",
            "boards/mw0abc/cards/mw0xyz.json",
            "boards/mw0abc/comments/mw0xyz/mw1c.json",
            "boards/mw0abc/history/mw0xyz/PC-Main-cli.json",
            "background-0a1b2c3d.json",
        ] {
            assert!(allowed(ok, Access::Write), "{ok}");
        }
        // The project sheet is never removed alone: it goes with its board.
        assert!(!allowed("boards/mw0abc/info.json", Access::Remove));
        assert!(!allowed("boards/../info.json", Access::Write));
        for ok in [
            "boards/mw0abc",
            "boards/mw0abc/cards/mw0xyz.json",
            "boards/mw0abc/comments/mw0xyz/mw1c.json",
            "boards/mw0abc/comments/mw0xyz",
            "boards/mw0abc/history/mw0xyz",
            "background-0a1b2c3d.json",
        ] {
            assert!(allowed(ok, Access::Remove), "{ok}");
        }
        let traps = [
            "",
            "boards",
            "../outside.json",
            "boards/../../Windows/win.ini",
            "boards/b1/../../x.json",
            "C:/Windows/System32/drivers/etc/hosts",
            "/etc/passwd",
            "boards/b1/cards/c1.exe",
            "boards/b1/cards/c1.json/../../evil.json",
            "boards/b 1/board.json",
            "boards/b1/cards/sub/c1.json",
            ".presence/../settings.json",
            "settings.json.bak",
            "background-.json",
            "background.json",
            "background-a (1).json",
            "background-..json",
            "boards\\b1\\board.json",
            "boards/b1/comments/c1/../../board.json",
            "boards/b1/comments/c1/x/y.json",
            "boards/b1/history/c1/h.txt",
            "boards/b1/notes/c1/n.json",
        ];
        for trap in traps {
            assert!(!allowed(trap, Access::Write), "écriture acceptée : {trap}");
            assert!(
                !allowed(trap, Access::Remove),
                "suppression acceptée : {trap}"
            );
        }
        // Whole folders other than one board, and settings/presence, can't be removed.
        for no in [
            "settings.json",
            ".presence/PC.json",
            "boards/b1/board.json",
            "boards/b1/cards",
            ".presence",
            "boards/b1/comments",
            "boards/b1/history/c1/PC.json",
        ] {
            assert!(!allowed(no, Access::Remove), "{no}");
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
    fn a_file_that_isnt_utf8_is_ignored_not_pending_and_never_overwritten() {
        let root = std::env::temp_dir().join(format!("todoom-ansi-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("boards/b1/cards")).unwrap();
        fs::write(root.join("boards/b1/board.json"), r#"{"id":"b1"}"#).unwrap();
        // « é » as a script writes it in ANSI, then a byte no UTF-8 text holds.
        fs::write(
            root.join("boards/b1/cards/c1.json"),
            b"{\"id\":\"c1\",\"title\":\"caf\xe9 \xff\"}",
        )
        .unwrap();
        let cache = Default::default();
        for _ in 0..2 {
            let loaded = load_rev(&root, &cache);
            assert!(loaded.pending.is_empty(), "the load is complete");
            assert_eq!(loaded.not_utf8, ["boards/b1/cards/c1.json"]);
            assert_eq!(loaded.files.len(), 1);
        }
        let err = refuse_unreadable(&root.join("boards/b1/cards/c1.json"), "c1.json").unwrap_err();
        assert!(err.contains("UTF-8"), "{err}");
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
    fn walk_cache_follows_changes() {
        let root = std::env::temp_dir().join(format!("todoom-walk-{}", std::process::id()));
        let cards = root.join("boards/b1/cards");
        fs::create_dir_all(&cards).unwrap();
        fs::write(root.join("boards/b1/board.json"), "board").unwrap();
        fs::write(cards.join("c1.json"), "v1").unwrap();
        fs::write(cards.join("skip.json.tmp"), "tmp").unwrap();
        let cache: FileCache = Default::default();

        assert_eq!(
            load(&root, &cache),
            [
                ("boards/b1/board.json".into(), "board".into()),
                ("boards/b1/cards/c1.json".into(), "v1".into())
            ]
        );

        fs::write(cards.join("c1.json"), "version 2").unwrap();
        fs::write(cards.join("c2.json"), "new").unwrap();
        fs::remove_file(root.join("boards/b1/board.json")).unwrap();
        assert_eq!(
            load(&root, &cache),
            [
                ("boards/b1/cards/c1.json".into(), "version 2".into()),
                ("boards/b1/cards/c2.json".into(), "new".into())
            ]
        );
        assert_eq!(cache.lock().unwrap().len(), 2);

        fs::remove_dir_all(&root).unwrap();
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
