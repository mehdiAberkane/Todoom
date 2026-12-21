//! Reading the data folder: listing its files, keeping them in memory, and loading them
//! all, the slow ones in the background.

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
    /// How the load went, for « Santé du dossier » (TOD-262).
    stats: LoadStats,
}

/// The figures of a load (TOD-262): files listed, how long listing and the whole load
/// took, how many files were read from the disk and how many came from the cache.
#[derive(Serialize, Default, Debug, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LoadStats {
    pub listed: usize,
    pub listing_ms: u64,
    pub total_ms: u64,
    pub read: usize,
    pub cached: usize,
}

impl Loaded {
    /// The files, when none is still being read.
    pub(crate) fn whole(self) -> Option<Vec<FileEntry>> {
        self.pending.is_empty().then_some(self.files)
    }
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
/// message rather than filling the memory, or showing part of the data (TOD-189). The
/// same data limit as a snapshot's (TOD-270): what loads is also saved and restored.
pub(crate) const MAX_DATA_FILES: usize = 100_000;
pub(crate) const MAX_TOTAL_BYTES: u64 = 200 * 1024 * 1024;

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
    let stats = LoadStats {
        listed: listed.len(),
        listing_ms: listing as u64,
        total_ms: ms as u64,
        read: read_now,
        cached: listed.len() - todo.len(),
    };
    Ok(Loaded {
        files,
        too_big,
        pending,
        not_utf8,
        revision,
        unchanged,
        stats,
    })
}

/// A load with nothing to read that takes longer is said in the log.
const SLOW_LOAD_MS: u128 = 300;

/// What the cache keeps for a file that isn't UTF-8 text: never valid JSON, never sent as content.
const NOT_UTF8: &str = "\u{0}todoom: not UTF-8";

pub(crate) fn read_file(path: &Path) -> std::io::Result<String> {
    fs::read_to_string(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::LazyLock;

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
        let loaded = load_rev(&root, &cache);
        // The figures of the load (TOD-262): all read the first time, from the cache after.
        assert_eq!(
            (loaded.stats.listed, loaded.stats.read, loaded.stats.cached),
            (3, 3, 0)
        );
        let first = loaded.revision;
        let again = load_rev(&root, &cache);
        assert_eq!((again.stats.read, again.stats.cached), (0, 3));
        assert_eq!(again.revision, first, "nothing changed");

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
}
