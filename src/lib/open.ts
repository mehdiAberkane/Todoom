import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./backend";
import { webUrl } from "./dev";
import { t } from "./i18n";

/**
 * A question of the desktop app, in a window of the system over its own; without
 * buttons named, yes or no. False when it could not be asked.
 */
export const askUser = (message: string, buttons: { ok?: string; cancel?: string } = {}) =>
  invoke<boolean>("ask_user", { message, ...buttons }).catch(() => false);

/**
 * Opens a web address in the system's browser, never inside the app's window.
 * The app asks before an unencrypted one (http); in a browser, that is the browser's job.
 */
export async function openExternal(text: string) {
  const url = webUrl(text);
  if (!url) return;
  if (!isTauri) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  if (url.startsWith("http:") && !(await askUser(t("link.insecure", { url: url.slice(0, 200) })))) return;
  await invoke("open_web_address", { url }).catch(() => {});
}
