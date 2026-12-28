//! The app's windows and its icon: the main window's place from one opening to the
//! next, the quick capture window and its global shortcut, the notification area
//! icon, and the PR/MR popup.

use super::*;

// ---- Main window place -----------------------------------------------------
// Windows doesn't keep where a window was: the app does. The main window comes back
// with its size, place (so its screen), maximized or full screen. The state is kept
// in this computer's app config folder (.window-state.json), never in the Drive
// folder, or the PC's right-hand screen would follow the window onto the Mac.
// Nothing is granted to the pages: the plugin's commands stay out of capabilities.

pub(crate) fn window_state_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    use tauri_plugin_window_state::{Builder, StateFlags};
    Builder::new()
        // Not VISIBLE: a window closed while hidden must not open hidden.
        .with_state_flags(
            StateFlags::SIZE
                | StateFlags::POSITION
                | StateFlags::MAXIMIZED
                | StateFlags::FULLSCREEN,
        )
        // Only the main window: the capture window is centred, the popup sits in its corner.
        .with_filter(|label| label == "main")
        .build()
}

/// Pixels of the title bar, below the invisible border, that must be on a screen.
const TITLE_BAR: (i64, i64) = (8, 28);
/// Width of title bar to grab the window by.
const GRAB_WIDTH: i64 = 120;

/// Whether a window whose outer top-left corner is (x, y), `width` wide, can still be
/// moved with the mouse: a piece of its title bar lies on one of the screens
/// (x, y, width, height), all in physical pixels.
pub(crate) fn title_bar_on_a_screen(
    x: i32,
    y: i32,
    width: u32,
    screens: &[(i32, i32, u32, u32)],
) -> bool {
    let (x, y, width) = (i64::from(x), i64::from(y), i64::from(width));
    screens.iter().any(|&(sx, sy, sw, sh)| {
        let (sx, sy, sw, sh) = (i64::from(sx), i64::from(sy), i64::from(sw), i64::from(sh));
        let shared = (x + width).min(sx + sw) - x.max(sx);
        y + TITLE_BAR.0 >= sy && y + TITLE_BAR.1 <= sy + sh && shared >= GRAB_WIDTH
    })
}

/// The plugin only checks that a corner of the window is on a screen: a window left
/// above a screen, or on one unplugged since, comes back centred on the main screen,
/// at its first size if it no longer fits there.
pub(crate) fn keep_main_window_in_view(window: &tauri::WebviewWindow) {
    if window.is_maximized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false) {
        return;
    }
    let (Ok(place), Ok(size), Ok(monitors)) = (
        window.outer_position(),
        window.outer_size(),
        window.available_monitors(),
    ) else {
        return;
    };
    let screens: Vec<_> = monitors
        .iter()
        .map(|m| {
            (
                m.position().x,
                m.position().y,
                m.size().width,
                m.size().height,
            )
        })
        .collect();
    if screens.is_empty() || title_bar_on_a_screen(place.x, place.y, size.width, &screens) {
        return;
    }
    log::info!(
        "fenêtre principale hors de vue ({}, {}) : recentrée",
        place.x,
        place.y
    );
    if let Ok(Some(main)) = window.primary_monitor() {
        let _ = window.set_position(*main.position());
        if size.width > main.size().width || size.height > main.size().height {
            let _ = window.set_size(tauri::LogicalSize::new(1360.0, 860.0));
        }
    }
    let _ = window.center();
}

// ---- Quick capture ---------------------------------------------------------
// A small window to note an idea from anywhere: a global shortcut, or the
// Todoom icon in the notification area. It only sends the title to the main
// window, which makes the card like any other (number, history, undo).

/// Ctrl + Alt + N, Cmd + Option + N on a Mac.
pub(crate) const CAPTURE_SHORTCUT: &str = "CommandOrControl+Alt+N";

pub(crate) fn open_capture(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("capture") {
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let built = tauri::WebviewWindowBuilder::new(app, "capture", tauri::WebviewUrl::default())
        .title(tr(
            "Todoom · capture rapide".into(),
            "Todoom · quick capture".into(),
        ))
        .inner_size(480.0, 190.0)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .center()
        .focused(true)
        .build();
    match built {
        Ok(window) => set_taskbar_icon(&window),
        Err(e) => log::warn!("fenêtre de capture impossible : {e}"),
    }
}

// ---- Where a window may go ---------------------------------------------------
// Every window shows Todoom's own page, and only that: a file dropped on one, or a
// link that got through, would replace it until the next start (TOD-245). Web
// addresses open in the browser (open_web_address).

pub(crate) fn may_show(url: &tauri::Url, dev: bool) -> bool {
    match (url.scheme(), url.host_str()) {
        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost")) => true,
        // The empty page a window may hold before its first one.
        ("about", _) => url.path() == "blank",
        ("http", Some("localhost")) => dev && url.port() == Some(1420),
        _ => false,
    }
}

pub(crate) fn navigation_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("navigation")
        .on_navigation(|_, url| {
            let ok = may_show(url, tauri::is_dev());
            if !ok {
                log::warn!("navigation refusée ({})", url.scheme());
            }
            ok
        })
        .build()
}

// ---- Taskbar (Windows) -------------------------------------------------------
// The taskbar draws a window's button with its big icon (ICON_BIG). Tauri (tao)
// only sets the small one, so Windows sometimes draws a blank page instead of
// Todoom's icon (TOD-76).

/// The id of the app's icon in the exe (tauri-build puts icons/icon.ico there).
#[cfg(windows)]
const EXE_ICON_RESOURCE_ID: usize = 32512;

/// Gives a window its big icon: the exe's own, at the size the taskbar uses on its screen.
#[cfg(windows)]
pub(crate) fn set_taskbar_icon(window: &tauri::WebviewWindow) {
    use ::windows::Win32::Foundation::{HINSTANCE, LPARAM, WPARAM};
    use ::windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use ::windows::Win32::UI::HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi};
    use ::windows::Win32::UI::WindowsAndMessaging::{
        ICON_BIG, IMAGE_ICON, LR_SHARED, LoadImageW, SM_CXICON, SM_CYICON, SendMessageW, WM_SETICON,
    };
    use ::windows::core::PCWSTR;
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    // SAFETY: plain Win32 calls on a window of this process; LR_SHARED icons are owned by
    // the system and never destroyed here.
    unsafe {
        let Ok(module) = GetModuleHandleW(None) else {
            return;
        };
        let dpi = GetDpiForWindow(hwnd);
        let icon = LoadImageW(
            Some(HINSTANCE(module.0)),
            // MAKEINTRESOURCE: a resource id passed where a name is expected.
            PCWSTR(EXE_ICON_RESOURCE_ID as *const u16),
            IMAGE_ICON,
            GetSystemMetricsForDpi(SM_CXICON, dpi),
            GetSystemMetricsForDpi(SM_CYICON, dpi),
            LR_SHARED,
        );
        match icon {
            Ok(icon) => {
                SendMessageW(
                    hwnd,
                    WM_SETICON,
                    Some(WPARAM(ICON_BIG as usize)),
                    Some(LPARAM(icon.0 as isize)),
                );
            }
            Err(e) => log::warn!("icône de la barre des tâches introuvable : {e}"),
        }
    }
}

#[cfg(not(windows))]
pub(crate) fn set_taskbar_icon(_window: &tauri::WebviewWindow) {}

// ---- Pinned shortcuts (Windows) ----------------------------------------------
// A pin is a copy of the Start menu shortcut, made by the installer: its icon is
// C:\Windows\Installer\{ProductCode}\ProductIcon. Each version is a new product,
// and the update removes the old product's folder: the pin goes blank (TOD-126).
// At start, the pins of this exe take their icon from the exe itself, which stays.

/// Where Explorer keeps the user's taskbar pins, under %APPDATA%.
#[cfg(windows)]
const TASKBAR_PINS: &str = r"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar";

/// Whether a shortcut to `target` with its icon in `icon` should take the icon of
/// `exe`: it opens this app, and its icon comes from another file. An empty icon is
/// already the target's own.
#[cfg(any(windows, test))]
fn pin_needs_exe_icon(target: &str, icon: &str, exe: &str) -> bool {
    let same = |a: &str, b: &str| a.trim().eq_ignore_ascii_case(b.trim());
    !exe.trim().is_empty() && same(target, exe) && !icon.trim().is_empty() && !same(icon, exe)
}

/// Gives this app's taskbar pins the exe's icon (see TASKBAR_PINS). Runs on its own
/// thread: it reads a few small files, and nothing waits on it.
#[cfg(windows)]
pub(crate) fn repair_pinned_icons() {
    use ::windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize};
    use ::windows::Win32::UI::Shell::{SHCNE_ASSOCCHANGED, SHCNF_IDLIST, SHChangeNotify};
    let (Ok(exe), Some(appdata)) = (std::env::current_exe(), std::env::var_os("APPDATA")) else {
        return;
    };
    let Ok(entries) = std::fs::read_dir(PathBuf::from(appdata).join(TASKBAR_PINS)) else {
        return;
    };
    // SAFETY: COM is started for this thread only, and stopped on the same thread.
    if unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_err() {
        return;
    }
    let mut repaired = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("lnk"))
        {
            continue;
        }
        match repair_pin(&path, &exe) {
            Ok(true) => {
                repaired += 1;
                log::info!("icône de l'épingle {} réparée", path.display());
            }
            Ok(false) => {}
            Err(e) => log::warn!("épingle {} illisible : {e}", path.display()),
        }
    }
    // SAFETY: plain Win32 calls; the icon cache is told to draw the shortcuts again.
    unsafe {
        if repaired > 0 {
            SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
        }
        CoUninitialize();
    }
}

/// Gives one shortcut the exe's icon if it opens the exe with another file's icon.
#[cfg(windows)]
fn repair_pin(path: &Path, exe: &Path) -> ::windows::core::Result<bool> {
    use ::windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, CoCreateInstance, IPersistFile, STGM_READWRITE,
    };
    use ::windows::Win32::UI::Shell::{IShellLinkW, SLGP_RAWPATH, ShellLink};
    use ::windows::core::{HSTRING, Interface, PCWSTR};
    let text = |buf: &[u16]| {
        String::from_utf16_lossy(&buf[..buf.iter().position(|&c| c == 0).unwrap_or(buf.len())])
    };
    // SAFETY: COM calls on objects made here, with buffers that outlive them.
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        let file: IPersistFile = link.cast()?;
        file.Load(&HSTRING::from(path.as_os_str()), STGM_READWRITE)?;
        let mut target = [0u16; 32768];
        link.GetPath(&mut target, std::ptr::null_mut(), SLGP_RAWPATH.0 as u32)?;
        let mut icon = [0u16; 32768];
        let mut index = 0;
        link.GetIconLocation(&mut icon, &mut index)?;
        let exe_text = exe.to_string_lossy();
        if !pin_needs_exe_icon(&text(&target), &text(&icon), &exe_text) {
            return Ok(false);
        }
        link.SetIconLocation(&HSTRING::from(exe.as_os_str()), 0)?;
        file.Save(PCWSTR::null(), true)?;
    }
    Ok(true)
}

#[cfg(not(windows))]
pub(crate) fn repair_pinned_icons() {}

#[cfg(any(windows, test))]
const WS_EX_TOOLWINDOW: isize = 0x80;
#[cfg(any(windows, test))]
const WS_EX_APPWINDOW: isize = 0x4_0000;

/// The extended style of a window kept off the taskbar: a tool window, never an app window.
#[cfg(any(windows, test))]
fn off_taskbar_style(ex_style: isize) -> isize {
    (ex_style & !WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW
}

/// Shows or hides the PR/MR popup. On Windows, done here: tao puts WS_EX_APPWINDOW back
/// each time it shows a window, and skip_taskbar only removes the button once, so the
/// popup got a taskbar button of its own (blank) at each notice (TOD-76). Shown as a
/// tool window, without taking the focus.
#[cfg(windows)]
fn show_popup(window: &tauri::WebviewWindow, visible: bool) -> Result<(), String> {
    use ::windows::Win32::UI::WindowsAndMessaging::{
        GWL_EXSTYLE, GetWindowLongPtrW, SW_HIDE, SW_SHOWNOACTIVATE, SetWindowLongPtrW, ShowWindow,
    };
    let hwnd = window.hwnd().map_err(|e| e.to_string())?;
    // SAFETY: plain Win32 calls on the popup, a window of this process.
    unsafe {
        if visible {
            let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, off_taskbar_style(style));
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        } else {
            let _ = ShowWindow(hwnd, SW_HIDE);
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn show_popup(window: &tauri::WebviewWindow, visible: bool) -> Result<(), String> {
    if visible {
        window.show()
    } else {
        window.hide()
    }
    .map_err(|e| e.to_string())
}

pub(crate) fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// The main window in front: a click on a card's notice in the popup opens the card there.
#[tauri::command]
pub(crate) fn show_main_window(app: AppHandle) {
    show_main(&app);
}

/// The icon in the notification area (menu bar on a Mac): capture, show, quit.
pub(crate) fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    let capture = MenuItem::with_id(
        app,
        "capture",
        tr("Capture rapide".into(), "Quick capture".into()),
        true,
        Some(CAPTURE_SHORTCUT),
    )?;
    let show = MenuItem::with_id(
        app,
        "show",
        tr("Afficher Todoom".into(), "Show Todoom".into()),
        true,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(
        app,
        "quit",
        tr("Quitter".into(), "Quit".into()),
        true,
        None::<&str>,
    )?;
    let menu = Menu::with_items(app, &[&capture, &show, &quit])?;
    let mut tray = TrayIconBuilder::with_id("todoom")
        .tooltip("Todoom")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "capture" => open_capture(app),
            "show" => show_main(app),
            // Closing the main window goes through its guard (changes not written yet).
            "quit" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.close();
                }
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

// ---- Popup ---------------------------------------------------------------------
// A small window of its own in the bottom right corner of the screen, above the
// other applications, that never takes the focus: the app's only notifications
// (TOD-212), about the PR/MR (a new one, a CI that failed, a merge) and the cards
// (a reminder, a due date, a card arrived in a column, the inbox). The main window sends it the notices; it sizes
// itself to them and hides when none is left.

pub(crate) const PR_POPUP: &str = "prpopup";
const PR_POPUP_WIDTH: f64 = 360.0;
const PR_POPUP_MARGIN: f64 = 16.0;

/// Creates the popup window, hidden, if it isn't there yet. Async: on Windows,
/// a window created from a synchronous command blocks the app.
#[tauri::command]
pub(crate) async fn open_pr_popup(app: AppHandle) -> Result<(), String> {
    if app.get_webview_window(PR_POPUP).is_some() {
        return Ok(());
    }
    tauri::WebviewWindowBuilder::new(&app, PR_POPUP, tauri::WebviewUrl::default())
        .title("Todoom")
        .inner_size(PR_POPUP_WIDTH, 120.0)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focusable(false)
        .focused(false)
        .visible(false)
        .shadow(true)
        .visible_on_all_workspaces(true)
        // macOS stops the timers of a page it takes for hidden (TOD-296).
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Where the popup goes, in physical pixels: the bottom right corner of the
/// screen's work area (above the taskbar or the Dock), its height capped by it.
pub(crate) fn pr_popup_place(
    area_x: i32,
    area_y: i32,
    area_w: u32,
    area_h: u32,
    scale: f64,
    height: f64,
) -> (f64, i32, i32) {
    let height = height
        .min(area_h as f64 / scale - 2.0 * PR_POPUP_MARGIN)
        .max(1.0);
    let x = area_x as f64 + area_w as f64 - (PR_POPUP_WIDTH + PR_POPUP_MARGIN) * scale;
    let y = area_y as f64 + area_h as f64 - (height + PR_POPUP_MARGIN) * scale;
    (height, x.round() as i32, y.round() as i32)
}

// The popup's clock (TOD-296). On a Mac the page's own timers may stop for good once the
// screen was locked, and the page isn't always told that the mouse left it: its notices
// then never went away. While the popup is shown, the app tells it that time passes, and
// whether the mouse is over it.

/// App → popup, twice a second: whether the mouse holds the notices.
const PR_POPUP_TICK: &str = "todoom://pr-tick";
const PR_POPUP_TICK_EVERY: Duration = Duration::from_millis(500);
/// A mouse that no longer moves was left there: it holds nothing any more.
const MOUSE_LEFT_AFTER: Duration = Duration::from_secs(60);

/// Whether the popup is shown, and whether its clock runs. One lock for both: a clock
/// never stops on a popup shown again meanwhile.
#[derive(Default)]
struct PopupClock {
    shown: bool,
    running: bool,
}
static POPUP_CLOCK: Mutex<PopupClock> = Mutex::new(PopupClock {
    shown: false,
    running: false,
});

/// Notes whether the popup is shown; true when a clock must be started for it.
fn clock_needed(clock: &mut PopupClock, shown: bool) -> bool {
    clock.shown = shown;
    let start = shown && !clock.running;
    clock.running |= start;
    start
}

/// Whether the clock goes on; it is over once this says no.
fn clock_goes_on(clock: &mut PopupClock) -> bool {
    clock.running = clock.shown;
    clock.running
}

fn popup_clock() -> std::sync::MutexGuard<'static, PopupClock> {
    POPUP_CLOCK.lock().unwrap_or_else(|e| e.into_inner())
}

/// Whether the mouse, at `mouse`, holds a window at `place` of `size`: over it, and moved
/// lately. `last` is where it was, and since when.
fn mouse_holds(
    mouse: (f64, f64),
    place: (f64, f64),
    size: (f64, f64),
    last: &mut Option<((f64, f64), Instant)>,
    now: Instant,
) -> bool {
    let since = match *last {
        Some((at, since)) if at == mouse => since,
        _ => now,
    };
    *last = Some((mouse, since));
    let over = mouse.0 >= place.0
        && mouse.0 < place.0 + size.0
        && mouse.1 >= place.1
        && mouse.1 < place.1 + size.1;
    over && now.duration_since(since) < MOUSE_LEFT_AFTER
}

/// The mouse, then the window's place and size, in one same unit.
type MouseAndWindow = ((f64, f64), (f64, f64), (f64, f64));

fn mouse_and_window(window: &tauri::WebviewWindow) -> tauri::Result<MouseAndWindow> {
    let (mouse, place, size) = (
        window.cursor_position()?,
        window.outer_position()?,
        window.outer_size()?,
    );
    // On a Mac, « physical » is points times the scale of the main screen for the mouse,
    // of its own screen for the window: back to points. Elsewhere, both are pixels.
    let (of_mouse, of_window) = if cfg!(target_os = "macos") {
        let main = window.primary_monitor()?.map_or(1.0, |m| m.scale_factor());
        (main, window.scale_factor()?)
    } else {
        (1.0, 1.0)
    };
    Ok((
        (mouse.x / of_mouse, mouse.y / of_mouse),
        (
            f64::from(place.x) / of_window,
            f64::from(place.y) / of_window,
        ),
        (
            f64::from(size.width) / of_window,
            f64::from(size.height) / of_window,
        ),
    ))
}

fn run_popup_clock(window: tauri::WebviewWindow) {
    std::thread::spawn(move || {
        let mut last = None;
        loop {
            std::thread::sleep(PR_POPUP_TICK_EVERY);
            if !clock_goes_on(&mut popup_clock()) {
                return;
            }
            let held = mouse_and_window(&window).is_ok_and(|(mouse, place, size)| {
                mouse_holds(mouse, place, size, &mut last, Instant::now())
            });
            let _ = window.emit_to(PR_POPUP, PR_POPUP_TICK, held);
        }
    });
}

/// Called by the popup itself after each change: its height in CSS pixels, 0 to hide.
#[tauri::command]
pub(crate) fn pr_popup_layout(window: tauri::WebviewWindow, height: f64) -> Result<(), String> {
    if window.label() != PR_POPUP {
        return Err("not the popup".into());
    }
    if clock_needed(&mut popup_clock(), height > 0.0) {
        run_popup_clock(window.clone());
    }
    if height <= 0.0 {
        return show_popup(&window, false);
    }
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or("no screen")?;
    let area = monitor.work_area();
    let (height, x, y) = pr_popup_place(
        area.position.x,
        area.position.y,
        area.size.width,
        area.size.height,
        monitor.scale_factor(),
        height,
    );
    window
        .set_size(tauri::LogicalSize::new(PR_POPUP_WIDTH, height))
        .map_err(|e| e.to_string())?;
    window
        .set_position(tauri::PhysicalPosition::new(x, y))
        .map_err(|e| e.to_string())?;
    show_popup(&window, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_popup_has_one_clock_while_it_is_shown() {
        let mut clock = PopupClock::default();
        assert!(!clock_needed(&mut clock, false));
        assert!(clock_needed(&mut clock, true));
        assert!(!clock_needed(&mut clock, true), "one is enough");
        assert!(clock_goes_on(&mut clock));
        // Hidden and shown again between two ticks: the same clock goes on.
        clock_needed(&mut clock, false);
        assert!(!clock_needed(&mut clock, true));
        assert!(clock_goes_on(&mut clock));
        clock_needed(&mut clock, false);
        assert!(!clock_goes_on(&mut clock));
        assert!(clock_needed(&mut clock, true), "the old one is over");
    }

    #[test]
    fn a_mouse_left_on_the_popup_ends_up_holding_nothing() {
        let (place, size, start) = ((100.0, 200.0), (360.0, 90.0), Instant::now());
        let mut last = None;
        let mut at = |mouse, secs| {
            mouse_holds(
                mouse,
                place,
                size,
                &mut last,
                start + Duration::from_secs(secs),
            )
        };
        assert!(!at((99.0, 210.0), 0));
        assert!(at((100.0, 210.0), 1));
        assert!(at((100.0, 210.0), 60), "still for less than a minute");
        assert!(!at((100.0, 210.0), 61));
        assert!(at((101.0, 210.0), 62), "moved again");
        assert!(!at((101.0, 290.0), 63), "just under it");
    }

    #[test]
    fn a_window_only_shows_todoom() {
        let shows = |url: &str, dev| may_show(&tauri::Url::parse(url).unwrap(), dev);
        for page in [
            "tauri://localhost/index.html",
            "http://tauri.localhost/",
            "https://tauri.localhost/",
            "about:blank",
        ] {
            assert!(shows(page, false), "{page}");
        }
        for other in [
            "file:///C:/Users/me/page.html",
            "https://example.com/",
            "http://tauri.localhost.example.com/",
            "data:text/html,x",
            "javascript:alert(1)",
            "http://localhost:1420/",
        ] {
            assert!(!shows(other, false), "{other}");
        }
        assert!(shows("http://localhost:1420/", true));
        assert!(!shows("http://localhost:8080/", true));
    }

    #[test]
    fn a_pin_of_the_app_takes_the_exe_icon_when_its_own_is_elsewhere() {
        let exe = r"C:\Program Files\Todoom\todoom.exe";
        let installer = r"C:\WINDOWS\Installer\{54BA4090-B1A5-40A6-A10B-6572EFFDB560}\ProductIcon";
        // As found on the PC (TOD-126): the old product's icon, gone with the update.
        assert!(pin_needs_exe_icon(exe, installer, exe));
        // Paths on Windows ignore case.
        assert!(pin_needs_exe_icon(&exe.to_uppercase(), installer, exe));
        // Already the exe's icon, or none (the target's own): left alone.
        assert!(!pin_needs_exe_icon(exe, exe, exe));
        assert!(!pin_needs_exe_icon(exe, &exe.to_lowercase(), exe));
        assert!(!pin_needs_exe_icon(exe, "", exe));
        // Another app's pin is never touched.
        assert!(!pin_needs_exe_icon(
            r"C:\Program Files\Kanade\kanade.exe",
            installer,
            exe
        ));
        assert!(!pin_needs_exe_icon("", installer, ""));
    }

    #[test]
    fn the_pr_popup_is_a_tool_window_never_an_app_window() {
        // As read on the running popup: WS_EX_APPWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST…
        let shown_by_tao = 0x4_0000 | 0x800_0000 | 0x8 | 0x100;
        let style = off_taskbar_style(shown_by_tao);
        assert_eq!(style & WS_EX_APPWINDOW, 0);
        assert_eq!(style & WS_EX_TOOLWINDOW, WS_EX_TOOLWINDOW);
        // The rest is kept: no activation, always on top.
        assert_eq!(style & (0x800_0000 | 0x8 | 0x100), 0x800_0000 | 0x8 | 0x100);
    }

    #[test]
    fn the_pr_popup_sits_in_the_bottom_right_corner_of_the_work_area() {
        // 1920×1040 work area (taskbar below), 100 %: 16 px from the right and the taskbar.
        assert_eq!(
            pr_popup_place(0, 0, 1920, 1040, 1.0, 200.0),
            (200.0, 1544, 824)
        );
        // 150 %, a second screen on the left: physical pixels, height kept in CSS pixels.
        assert_eq!(
            pr_popup_place(-2880, 0, 2880, 1620, 1.5, 200.0),
            (200.0, -564, 1296)
        );
        // Taller than the screen: capped.
        assert_eq!(pr_popup_place(0, 0, 1920, 1040, 1.0, 5000.0).0, 1008.0);
    }
    #[test]
    fn a_window_counts_as_in_view_while_its_title_bar_can_be_grabbed() {
        let two = [(0, 0, 1920, 1080), (1920, 0, 2560, 1440)];
        // On the main screen, on the right-hand one, snapped to its right half.
        assert!(title_bar_on_a_screen(100, 100, 1360, &two));
        assert!(title_bar_on_a_screen(3200 - 7, 0, 1280 + 14, &two));
        // Across both screens: the title bar is on each.
        assert!(title_bar_on_a_screen(1500, 50, 1000, &two));
        // Maximized windows sit 8 px out of the screen on Windows.
        assert!(title_bar_on_a_screen(-8, -8, 1936, &two[..1]));
    }

    #[test]
    fn a_window_out_of_reach_is_said_out_of_view() {
        let main = [(0, 0, 1920, 1080)];
        // It was on the right-hand screen, unplugged since.
        assert!(!title_bar_on_a_screen(2000, 100, 1360, &main));
        // Only a corner left on the screen: the plugin would keep it there.
        assert!(!title_bar_on_a_screen(1900, 100, 1360, &main));
        assert!(!title_bar_on_a_screen(-1300, 100, 1360, &main));
        // Its title bar above the screen, or below it.
        assert!(!title_bar_on_a_screen(100, -200, 1360, &main));
        assert!(!title_bar_on_a_screen(100, 1070, 1360, &main));
        // No screen at all.
        assert!(!title_bar_on_a_screen(100, 100, 1360, &[]));
    }
}

/// The COM side, on a shortcut made in a temporary folder: never the user's pins.
#[cfg(all(windows, test))]
mod pin_tests {
    use super::*;
    use ::windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
        IPersistFile,
    };
    use ::windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
    use ::windows::core::{HSTRING, Interface};

    fn icon_of(link: &IShellLinkW) -> String {
        let mut icon = [0u16; 1024];
        let mut index = 0;
        // SAFETY: a COM object made in this test, with a buffer that outlives the call.
        unsafe { link.GetIconLocation(&mut icon, &mut index) }.unwrap();
        let end = icon.iter().position(|&c| c == 0).unwrap_or(icon.len());
        format!("{},{index}", String::from_utf16_lossy(&icon[..end]))
    }

    #[test]
    fn a_pin_whose_icon_is_gone_gets_the_exe_icon_on_disk() {
        let dir = std::env::temp_dir().join(format!("todoom-pin-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = std::env::current_exe().unwrap();
        let pin = dir.join("Todoom.lnk");
        let other = dir.join("Autre.lnk");
        // SAFETY: COM for this test's thread, on objects made here.
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            for (path, target) in [(&pin, exe.clone()), (&other, dir.join("autre.exe"))] {
                let link: IShellLinkW =
                    CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
                link.SetPath(&HSTRING::from(target.as_os_str())).unwrap();
                link.SetIconLocation(
                    &HSTRING::from(r"C:\WINDOWS\Installer\{gone}\ProductIcon"),
                    0,
                )
                .unwrap();
                let file: IPersistFile = link.cast().unwrap();
                file.Save(&HSTRING::from(path.as_os_str()), true).unwrap();
            }
        }
        assert!(repair_pin(&pin, &exe).unwrap());
        assert!(!repair_pin(&other, &exe).unwrap());
        // Done again: nothing left to do.
        assert!(!repair_pin(&pin, &exe).unwrap());
        // SAFETY: as above.
        let read = |path: &Path| unsafe {
            let link: IShellLinkW =
                CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
            let file: IPersistFile = link.cast().unwrap();
            file.Load(
                &HSTRING::from(path.as_os_str()),
                ::windows::Win32::System::Com::STGM_READ,
            )
            .unwrap();
            icon_of(&link)
        };
        assert_eq!(read(&pin), format!("{},0", exe.display()));
        assert!(read(&other).contains("ProductIcon"));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
