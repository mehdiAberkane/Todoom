// Shows what the cards have to say: in the app's popup window (popup.ts), and through
// the browser's Notification API in a browser, where permission is asked the first time
// something is to be shown and a refusal is remembered by the browser.
import { isTauri } from "./backend";
import type { Data } from "./store";
import type { AppSettings } from "../types";
import { arrivals, cardsNotify, dueOn, freshDue, noticesFor, notificationsOn, notifySettings, reminderNotices, ringing, type DueMemory, type Notice, type Snapshot } from "./notify";
import { cardNotices, showInPopup } from "./popup";
import { toISODate } from "./utils";
import { t } from "./i18n";

// Due cards already notified today, on this computer only.
const DUE_KEY = "todoom.notifiedDue";

function readMemory(): DueMemory | null {
  try {
    return JSON.parse(localStorage.getItem(DUE_KEY) ?? "null");
  } catch {
    return null;
  }
}

function writeMemory(memory: DueMemory) {
  try {
    localStorage.setItem(DUE_KEY, JSON.stringify(memory));
  } catch {
    /* at worst, notified again */
  }
}

/**
 * After each read, notifies what arrived in a watched column and what is due today.
 * `here`: the settings that apply on this computer, not the shared ones that `next` holds
 * (TOD-299: notifications turned off on one computer only went on).
 */
export function notifyChanges(prev: Data, next: Data, prevComplete: boolean, here: AppSettings) {
  if (!cardsNotify(here)) return;
  const settings = notifySettings(here);
  const arrived = arrivals(prev, next, settings.columns, prevComplete);
  let due: ReturnType<typeof dueOn> = [];
  if (settings.due) {
    const today = toISODate(new Date());
    const result = freshDue(dueOn(next, today), today, readMemory());
    due = result.fresh;
    writeMemory(result.memory);
  }
  show(noticesFor(arrived, due)).catch(() => {});
}

// Reminders already notified, on this computer only.
const RUNG_KEY = "todoom.notifiedReminders";

/**
 * Notifies the reminders that have rung and not been shown here yet (TOD-166). Turned off
 * on this computer, they are only noted: they don't all come at once when turned on again.
 */
export function ringReminders(data: Snapshot, here: AppSettings, now = new Date()) {
  let seen: string[] = [];
  try {
    const saved = JSON.parse(localStorage.getItem(RUNG_KEY) ?? "[]");
    if (Array.isArray(saved)) seen = saved;
  } catch {
    /* at worst, notified again */
  }
  const fresh = ringing(data, now).filter((r) => !seen.includes(r.key));
  if (!fresh.length) return;
  try {
    localStorage.setItem(RUNG_KEY, JSON.stringify([...seen, ...fresh.map((r) => r.key)].slice(-500)));
  } catch {
    /* at worst, notified again */
  }
  if (cardsNotify(here)) show(reminderNotices(fresh)).catch(() => {});
}

/** Google Drive stopped (TOD-300): said until closed, the cards no longer travel. Not a card's notice: only the switch of all of them cuts it. */
export function notifyDriveStopped(here: AppSettings) {
  if (notificationsOn(here)) show([{ tone: "due", title: t("drive.stoppedTitle"), body: t("drive.stoppedBody"), stays: true }]).catch(() => {});
}

export type NotifyPermission = "granted" | "denied" | "default" | "unsupported";

export async function notifyPermission(): Promise<NotifyPermission> {
  if (isTauri) return "granted"; // a window of the app: nothing to allow
  if (typeof Notification === "undefined") return "unsupported";
  return Notification.permission;
}

/** Asks for permission if needed; true when notifications can be shown. */
export async function ensurePermission(): Promise<boolean> {
  if (isTauri) return true;
  if (typeof Notification === "undefined") return false;
  if (Notification.permission === "default") await Notification.requestPermission();
  return Notification.permission === "granted";
}

export async function show(notices: Notice[]): Promise<void> {
  if (!notices.length || !(await ensurePermission())) return;
  if (isTauri) return showInPopup(cardNotices(notices));
  for (const n of notices) new Notification(n.title, { body: n.body });
}
