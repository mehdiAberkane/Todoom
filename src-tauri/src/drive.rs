//! Is Google Drive running (TOD-300)? Stopped, it leaves the files readable and nothing
//! shows that the computers no longer see each other's changes. Google documents no way to
//! ask it whether it is paused, signed out or done sending: only its process is looked at.

use super::*;

#[derive(Serialize, Debug, PartialEq)]
pub(crate) struct DriveReport {
    /// The data folder is in Google Drive.
    folder: bool,
    /// None where Google ships no Drive application (Linux).
    running: Option<bool>,
    /// The application was found: it can be started from here.
    installed: bool,
}

/// Is this folder in Google Drive? The marks Drive leaves come first: they don't depend on
/// its language. The names are for a virtual drive that is gone, Drive being stopped.
fn in_drive(path: &Path) -> bool {
    path.ancestors().any(|dir| {
        let name = dir
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let in_cloud_storage = || {
            dir.parent()
                .and_then(Path::file_name)
                .is_some_and(|n| n == "CloudStorage")
        };
        matches!(name.as_str(), "Mon Drive" | "My Drive" | "Google Drive")
            || (name.starts_with("GoogleDrive") && in_cloud_storage())
            || [
                ".tmp.drivedownload",
                ".tmp.driveupload",
                ".shortcut-targets-by-id",
            ]
            .iter()
            .any(|mark| dir.join(mark).is_dir())
    })
}

/// The newest GoogleDriveFS.exe under its folder, which holds one folder per version.
#[cfg(any(windows, test))]
fn newest_drive_exe(base: &Path) -> Option<PathBuf> {
    let version = |name: &str| -> Option<Vec<u32>> {
        name.split('.').map(|part| part.parse().ok()).collect()
    };
    fs::read_dir(base)
        .ok()?
        .flatten()
        .filter_map(|e| {
            let version = version(e.file_name().to_str()?)?;
            let exe = e.path().join("GoogleDriveFS.exe");
            exe.is_file().then_some((version, exe))
        })
        .max()
        .map(|(_, exe)| exe)
}

/// The Drive application, looked for where Google installs it: never a path from the page.
fn drive_app() -> Option<PathBuf> {
    #[cfg(windows)]
    return ["ProgramW6432", "ProgramFiles"]
        .iter()
        .filter_map(std::env::var_os)
        .find_map(|dir| {
            newest_drive_exe(&PathBuf::from(dir).join("Google").join("Drive File Stream"))
        });
    #[cfg(target_os = "macos")]
    return std::iter::once(PathBuf::from("/Applications"))
        .chain(std::env::var_os("HOME").map(|home| PathBuf::from(home).join("Applications")))
        .map(|dir| dir.join("Google Drive.app"))
        .find(|app| app.is_dir());
    #[cfg(not(any(windows, target_os = "macos")))]
    None
}

/// Is a program of this file name running in this user's session? None: it can't be told.
#[cfg(windows)]
fn is_running(program: &str) -> Option<bool> {
    use ::windows::Win32::Foundation::CloseHandle;
    use ::windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    use ::windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;

    let session = |pid: u32| {
        let mut id = 0;
        // SAFETY: `id` outlives the call, which only writes to it.
        unsafe { ProcessIdToSessionId(pid, &mut id) }
            .ok()
            .map(|()| id)
    };
    let ours = session(std::process::id());
    // SAFETY: the snapshot is closed below, and `entry` has the size the calls ask for.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut found = false;
        let mut more = Process32FirstW(snapshot, &mut entry).is_ok();
        while more && !found {
            let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(0);
            let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
            found = name.eq_ignore_ascii_case(program) && session(entry.th32ProcessID) == ours;
            more = Process32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
        Some(found)
    }
}

#[cfg(target_os = "macos")]
fn is_running(program: &str) -> Option<bool> {
    // SAFETY: each buffer is given with its own size, and only what was written is read.
    unsafe {
        let count = libc::proc_listallpids(std::ptr::null_mut(), 0);
        if count <= 0 {
            return None;
        }
        // Some room for the programs started meanwhile.
        let mut pids = vec![0 as libc::c_int; count as usize + 64];
        let bytes = (pids.len() * size_of::<libc::c_int>()) as libc::c_int;
        let count = libc::proc_listallpids(pids.as_mut_ptr().cast(), bytes);
        if count <= 0 {
            return None;
        }
        pids.truncate(count as usize);
        let mut path = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        Some(pids.into_iter().any(|pid| {
            let len = libc::proc_pidpath(pid, path.as_mut_ptr().cast(), path.len() as u32);
            len > 0
                && Path::new(&*String::from_utf8_lossy(&path[..len as usize]))
                    .file_name()
                    .is_some_and(|name| name == program)
        }))
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn is_running(_program: &str) -> Option<bool> {
    None
}

const DRIVE_PROGRAM: &str = if cfg!(windows) {
    "GoogleDriveFS.exe"
} else {
    "Google Drive"
};

/// Whether the data folder is in Google Drive, and Google Drive running.
#[tauri::command]
pub(crate) async fn drive_status(app: AppHandle) -> Result<DriveReport, String> {
    blocking(app, |app| {
        let dir = app
            .state::<AppState>()
            .config
            .lock()
            .unwrap()
            .data_dir
            .clone();
        Ok(DriveReport {
            folder: dir.is_some_and(|dir| in_drive(Path::new(&dir))),
            running: is_running(DRIVE_PROGRAM),
            installed: drive_app().is_some(),
        })
    })
    .await
}

/// Starts Google Drive again, at the user's request.
#[tauri::command]
pub(crate) async fn start_drive(app: AppHandle) -> Result<(), String> {
    blocking(app, |_| {
        let Some(drive) = drive_app() else {
            return Err(tr(
                "Google Drive est introuvable sur cet ordinateur.".into(),
                "Google Drive was not found on this computer.".into(),
            ));
        };
        let mut command = if cfg!(target_os = "macos") {
            let mut open = std::process::Command::new("/usr/bin/open");
            open.arg(&drive);
            open
        } else {
            std::process::Command::new(&drive)
        };
        command.spawn().map(|_| ()).map_err(|e| {
            tr(
                format!("Google Drive n'a pas démarré : {e}"),
                format!("Google Drive did not start: {e}"),
            )
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("todoom-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_folder_of_google_drive_is_told_from_another() {
        let root = temp("drive-folder");
        let data = root.join("Ma synchro/Projets/Todoom");
        fs::create_dir_all(&data).unwrap();
        assert!(!in_drive(&data));
        // Whatever its name, the folder Drive mirrors holds its working folders.
        fs::create_dir_all(root.join("Ma synchro/.tmp.driveupload")).unwrap();
        assert!(in_drive(&data));
        // Not there any more (a virtual drive, Drive being stopped): by name.
        assert!(in_drive(&root.join("gone/Mon Drive/Todoom")));
        assert!(in_drive(&root.join(
            "Library/CloudStorage/GoogleDrive-a@example.org/Meine Ablage/Todoom"
        )));
        // Another tool's folder.
        assert!(!in_drive(&root.join("OneDrive/Todoom")));
        assert!(!in_drive(
            &root.join("Library/CloudStorage/OneDrive-Personal/Todoom")
        ));
        assert!(!in_drive(&root.join("GoogleDriveNotes/Todoom")));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn the_newest_installed_version_is_started() {
        let base = temp("drive-app");
        assert_eq!(newest_drive_exe(&base), None);
        for dir in ["99.0.1.0", "135.0.1.0", "Drivers", "136.0.0.0"] {
            fs::create_dir_all(base.join(dir)).unwrap();
        }
        for dir in ["99.0.1.0", "135.0.1.0", "Drivers"] {
            fs::write(base.join(dir).join("GoogleDriveFS.exe"), "").unwrap();
        }
        // 136 is being installed: its program isn't there yet.
        assert_eq!(
            newest_drive_exe(&base),
            Some(base.join("135.0.1.0").join("GoogleDriveFS.exe"))
        );
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn a_running_program_is_found_by_its_name() {
        let me = std::env::current_exe().unwrap();
        let me = me.file_name().unwrap().to_str().unwrap();
        let known = cfg!(any(windows, target_os = "macos"));
        assert_eq!(is_running(me), known.then_some(true));
        assert_eq!(is_running("no-such-program"), known.then_some(false));
    }
}
