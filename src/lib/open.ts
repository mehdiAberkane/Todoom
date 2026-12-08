import { ask } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isTauri } from "./backend";
import { webUrl } from "./dev";
import { t } from "./i18n";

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
  if (url.startsWith("http:") && !(await ask(t("link.insecure", { url: url.slice(0, 200) }), { title: "Todoom", kind: "warning" }).catch(() => false))) return;
  await openUrl(url).catch(() => {});
}
