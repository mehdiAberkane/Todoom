//! What the page asks of the system on its own (TOD-211): a yes or no question, and
//! a web address to open in the browser.

use tauri::{AppHandle, WebviewWindow};

use crate::blocking;

/// A warning with two buttons, over the window asking; yes or no when none are named.
#[tauri::command]
pub(crate) async fn ask_user(
    app: AppHandle,
    window: WebviewWindow,
    message: String,
    ok: Option<String>,
    cancel: Option<String>,
) -> Result<bool, String> {
    blocking(app, move |app| {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
        let buttons = match (ok, cancel) {
            (Some(ok), Some(cancel)) => MessageDialogButtons::OkCancelCustom(ok, cancel),
            _ => MessageDialogButtons::YesNo,
        };
        Ok(app
            .dialog()
            .message(message)
            .title("Todoom")
            .kind(MessageDialogKind::Warning)
            .buttons(buttons)
            .parent(&window)
            .blocking_show())
    })
    .await
}

/// A web address, as the browser will get it: http(s) only, whatever the page checked.
fn web_address(url: &str) -> Result<String, String> {
    match tauri::Url::parse(url) {
        Ok(u) if matches!(u.scheme(), "http" | "https") => Ok(u.into()),
        _ => Err("only http(s) addresses are opened".into()),
    }
}

/// Opens a web address in the system's browser.
#[tauri::command]
pub(crate) async fn open_web_address(app: AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let url = web_address(&url)?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_web_addresses_are_opened() {
        assert_eq!(
            web_address("https://example.org/a?b=1").unwrap(),
            "https://example.org/a?b=1"
        );
        assert!(web_address("HTTP://example.org").is_ok());
        for refused in [
            "file:///C:/Windows/System32/calc.exe",
            "C:\\Windows\\System32\\calc.exe",
            "\\\\server\\share\\a.exe",
            "javascript:alert(1)",
            "ms-settings:about",
            "calc.exe",
            "",
        ] {
            assert!(web_address(refused).is_err(), "{refused}");
        }
    }
}
