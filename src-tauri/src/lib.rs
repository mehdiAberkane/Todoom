//! Todoom backend: stores everything as small JSON files inside a folder
//! (typically synced by Google Drive) and notifies the UI when another
//! machine changes something.

use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Component, Path, PathBuf},
    sync::{Arc, Condvar, Mutex},
    thread,
    time::{Duration, Instant, SystemTime},
};

use notify_debouncer_mini::{
    DebounceEventResult, DebouncedEventBatch, Debouncer, new_debouncer,
    notify::{RecommendedWatcher, RecursiveMode},
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

mod archive;
mod attachments;
mod data;
mod drive;
mod export;
mod folder;
mod inbox;
mod links;
mod load;
mod local_settings;
mod local_trash;
mod paths;
mod reading;
mod reviews;
mod sites;
mod snapshots;
mod update_note;
mod windows;

use archive::*;
use attachments::*;
use data::*;
use drive::*;
use export::*;
use folder::*;
use inbox::*;
use links::*;
use load::*;
use local_settings::*;
use local_trash::*;
use paths::*;
use reading::*;
use reviews::*;
use sites::*;
use snapshots::*;
use update_note::*;
use windows::*;

/// Messages shown to the user follow the interface language, French by default.
static ENGLISH: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn tr(fr: String, en: String) -> String {
    if ENGLISH.load(std::sync::atomic::Ordering::Relaxed) {
        en
    } else {
        fr
    }
}

#[tauri::command]
fn set_language(lang: String) {
    ENGLISH.store(lang == "en", std::sync::atomic::Ordering::Relaxed);
}
/// Filesystem events this soon after one of our own writes are ignored.
const SELF_WRITE_GRACE: Duration = Duration::from_secs(3);

#[derive(Default, Clone, Serialize, Deserialize)]
struct Config {
    data_dir: Option<String>,
    /// Forge hosts (GitLab instances) the user allowed (true) or refused (false) on
    /// this computer, for the PR/MR panel. github.com and gitlab.com need no answer.
    #[serde(default)]
    forge_hosts: HashMap<String, bool>,
    /// Repositories allowed or refused on this computer, by "forge:host/path" in lower
    /// case (TOD-244). None: never asked yet.
    #[serde(default)]
    forge_repos: Option<HashMap<String, bool>>,
}

fn save_config(app: &AppHandle, cfg: &Config) -> Result<(), String> {
    write_config(&config_path(app)?, cfg)
}

/// The last good config.json, kept beside it.
fn backup_of(path: &Path) -> PathBuf {
    path.with_extension("json.bak")
}

fn read_config(path: &Path) -> Option<Config> {
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

/// Writes config.json through a temp file, after keeping the one it replaces
/// when that one reads: a cut at the wrong moment must not lose the data folder.
fn write_config(path: &Path, cfg: &Config) -> Result<(), String> {
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    if read_config(path).is_some() {
        let _ = fs::copy(path, backup_of(path));
    }
    write_atomic(path, &json)
}

/// The settings of config.json, else those of its backup, which is then written
/// back: the todoom command reads the data folder there too.
fn restore_config(path: &Path) -> Config {
    if let Some(cfg) = read_config(path) {
        return cfg;
    }
    let Some(cfg) = read_config(&backup_of(path)) else {
        return Config::default();
    };
    log::warn!("config.json illisible : reprise de sa copie");
    if let Err(e) = write_config(path, &cfg) {
        log::warn!("config.json non réécrit : {e}");
    }
    cfg
}

/// Paths we touched recently: (when, whether it covers everything below it).
type RecentWrites = Arc<Mutex<HashMap<PathBuf, (Instant, bool)>>>;

/// Last content read for a file, reused while its size and modification time are unchanged.
struct CachedFile {
    modified: SystemTime,
    len: u64,
    content: String,
}

#[derive(Default)]
struct AppState {
    config: Mutex<Config>,
    recent_writes: RecentWrites,
    watcher: Mutex<Option<Debouncer<RecommendedWatcher>>>,
    files: FileCache,
    /// Files being read by a background reader, possibly started by an earlier load.
    reading: Arc<Reading>,
    /// The last folder picked in the folder dialog (pick_data_dir): with the Drive
    /// folder found and the current one, the only folders set_data_dir accepts.
    picked_dir: Mutex<Option<String>>,
}

/// Runs disk work on a blocking thread. Synchronous Tauri commands run on the main
/// thread, so a slow drive (Google Drive's virtual G:) would freeze keyboard input.
async fn blocking<T, F>(app: AppHandle, work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&AppHandle) -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || work(&app))
        .await
        .map_err(|e| e.to_string())?
}

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("config.json"))
}

fn load_config(app: &AppHandle) -> Config {
    let mut cfg = config_path(app)
        .map(|p| restore_config(&p))
        .unwrap_or_default();
    if cfg!(debug_assertions)
        && let Ok(own) = app.path().app_local_data_dir()
    {
        let dir = dev_data_dir(std::env::var("TODOOM_DEV_DIR").ok(), cfg.data_dir, &own);
        if let Err(e) = fs::create_dir_all(&dir) {
            log::warn!("dossier de développement non créé : {e}");
        }
        cfg.data_dir = Some(dir);
    }
    cfg
}

/// A development build (`npm run tauri dev`) is another application than the one
/// installed (TOD-258): its own settings, snapshots and window, and beside the
/// installed one rather than bringing it forward. The user's folder isn't in them.
fn identifier(installed: &str, dev: bool) -> String {
    if dev {
        format!("{installed}.dev")
    } else {
        installed.to_string()
    }
}

/// The data folder of a development build: TODOOM_DEV_DIR, else the one chosen in it,
/// else one of its own, so that it never proposes the user's Drive folder.
fn dev_data_dir(asked: Option<String>, chosen: Option<String>, own: &Path) -> String {
    asked
        .filter(|dir| !dir.trim().is_empty())
        .or(chosen)
        .unwrap_or_else(|| own.join("Todoom").to_string_lossy().into_owned())
}

#[tauri::command]
fn hostname() -> String {
    gethostname::gethostname().to_string_lossy().into_owned()
}

/// Starts Todoom again: macOS needs it once an update is installed (TOD-210).
#[tauri::command]
fn restart_app(app: AppHandle) {
    app.request_restart()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut context = tauri::generate_context!();
    let id = identifier(&context.config().identifier, cfg!(debug_assertions));
    context.config_mut().identifier = id;
    tauri::Builder::default()
        // First of the plugins: starting Todoom again only brings the running window
        // forward, so two windows never write the same folder.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app)
        }))
        // Journal in the app's log folder (%LOCALAPPDATA%\fr.devsecopsforce.todoom\logs on
        // Windows, ~/Library/Logs/fr.devsecopsforce.todoom on macOS), one old file kept.
        .plugin(
            tauri_plugin_log::Builder::new()
                .clear_targets()
                .target(tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some("todoom".into()),
                    },
                ))
                .target(tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::Stderr,
                ))
                .level(log::LevelFilter::Info)
                .max_file_size(1_000_000)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepOne)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(window_state_plugin())
        .plugin(navigation_plugin())
        .manage(AppState::default())
        .setup(|app| {
            let handle = app.handle().clone();
            let state = app.state::<AppState>();
            *state.config.lock().unwrap() = load_config(&handle);
            log::info!("Todoom {} démarré", app.package_info().version);
            start_watcher(&handle, &state);
            // Quick capture: a shortcut taken by another program, or no notification
            // area, only loses that way in; the app runs as usual.
            {
                use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
                let shortcuts = tauri_plugin_global_shortcut::Builder::new()
                    .with_handler(|app, _shortcut, event| {
                        if event.state == ShortcutState::Pressed {
                            open_capture(app);
                        }
                    })
                    .build();
                if let Err(e) = app.handle().plugin(shortcuts) {
                    log::warn!("raccourcis globaux indisponibles : {e}");
                } else if let Err(e) = app.global_shortcut().register(CAPTURE_SHORTCUT) {
                    log::warn!("raccourci {CAPTURE_SHORTCUT} indisponible : {e}");
                }
            }
            if let Err(e) = build_tray(app) {
                log::warn!("icône de notification impossible : {e}");
            }
            // Shows which build is running, e.g. "Todoom v0.2.1".
            if let Some(window) = app.get_webview_window("main") {
                let dev = if cfg!(debug_assertions) { " (dev)" } else { "" };
                let _ = window.set_title(&format!("Todoom v{}{dev}", app.package_info().version));
                set_taskbar_icon(&window);
                keep_main_window_in_view(&window);
            }
            std::thread::spawn(repair_pinned_icons);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_data_dir,
            set_language,
            set_data_dir,
            suggest_data_dir,
            pick_data_dir,
            hostname,
            drive_status,
            start_drive,
            load_all,
            write_file,
            remove_path,
            write_attachment,
            read_attachment,
            has_attachment,
            put_away_conflict,
            reveal_attachment,
            list_snapshots,
            take_snapshot,
            delete_snapshot,
            check_snapshot,
            restore_snapshot,
            list_local_trash,
            restore_local_trash,
            empty_local_trash,
            save_export,
            list_reading,
            write_reading,
            remove_reading,
            list_inbox,
            read_inbox,
            remove_inbox,
            list_reviews,
            read_ci,
            read_plugin,
            read_svn,
            log_review_pass,
            forge_hosts,
            set_forge_host,
            forge_repos,
            set_forge_repos,
            local_settings,
            save_local_settings,
            agent_approvals,
            save_agent_approvals,
            update_note,
            save_update_note,
            restart_app,
            ask_user,
            open_web_address,
            read_archive,
            read_conflicts,
            archive_card_files,
            move_card_to_board,
            open_pr_popup,
            show_main_window,
            pr_popup_layout
        ])
        .run(context)
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_development_build_never_opens_the_users_folder() {
        assert_eq!(identifier("fr.x.todoom", true), "fr.x.todoom.dev");
        assert_eq!(identifier("fr.x.todoom", false), "fr.x.todoom");
        let own = Path::new("local");
        let its_own = own.join("Todoom").to_string_lossy().into_owned();
        assert_eq!(dev_data_dir(None, None, own), its_own);
        assert_eq!(dev_data_dir(Some(" ".into()), None, own), its_own);
        assert_eq!(dev_data_dir(None, Some("chosen".into()), own), "chosen");
        assert_eq!(
            dev_data_dir(Some("asked".into()), Some("chosen".into()), own),
            "asked"
        );
    }

    #[test]
    fn an_older_settings_file_still_reads() {
        let cfg: Config = serde_json::from_str(r#"{"data_dir":"G:\\Mon Drive\\Todoom"}"#).unwrap();
        assert!(cfg.forge_hosts.is_empty());
        assert!(cfg.data_dir.is_some());
    }

    #[test]
    fn a_cut_config_file_keeps_the_data_folder() {
        let dir = std::env::temp_dir().join(format!("todoom-config-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.json");
        assert!(restore_config(&path).data_dir.is_none());
        let mut cfg = Config {
            data_dir: Some("first".into()),
            ..Config::default()
        };
        write_config(&path, &cfg).unwrap();
        cfg.forge_hosts.insert("git.example.org".into(), true);
        write_config(&path, &cfg).unwrap();
        fs::write(&path, "{\"data_dir\":\"fi").unwrap();
        assert_eq!(restore_config(&path).data_dir.as_deref(), Some("first"));
        // Written back, whole, for the todoom command.
        assert_eq!(
            read_config(&path).unwrap().data_dir.as_deref(),
            Some("first")
        );
        // A file gone altogether is found again the same way.
        fs::remove_file(&path).unwrap();
        assert_eq!(restore_config(&path).data_dir.as_deref(), Some("first"));
        let _ = fs::remove_dir_all(&dir);
    }
}
