// The popup window in the corner of the screen, seen from the main one: what it has
// to show waits here until it says it received it (it may still be loading). The PR/MR
// (prWatcher.ts) and the cards (notifier.ts) go through it, the app's only notifications (TOD-212).
import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { isTauri } from "./backend";
import type { Notice } from "./notify";
import { openExternal } from "./open";
import type { PrNotice } from "./reviewWatch";

/** Main → popup: notices to show. Popup → main: ready, received (ids), open (address, or card). */
export const POPUP_NOTICES = "todoom://pr-notices";
export const POPUP_READY = "todoom://pr-ready";
export const POPUP_ACK = "todoom://pr-ack";
export const POPUP_OPEN = "todoom://pr-open";
export const POPUP_OPEN_CARD = "todoom://popup-open-card";
/** Main → popup: notifications were turned off, nothing stays. */
export const POPUP_CLEAR = "todoom://popup-clear";
/** App → popup, twice a second while it is shown: whether the mouse holds the notices (windows.rs). */
export const POPUP_TICK = "todoom://pr-tick";
const POPUP = "prpopup";

/** A notice about the board's cards, beside those of the PR/MR. */
export interface CardNotice extends Notice {
  id: string;
  kind: "card";
}
export type PopupNotice = PrNotice | CardNotice;

/** How long a notice is shown, and what those left get once the mouse goes away. */
export const SHOW_MS = 8_000;
const AFTER_MOUSE_MS = 3_000;

/** A notice, and when it goes: a reminder only when it is closed. */
export type ShownNotice = PopupNotice & { until: number };
export const shownFrom = (notice: PopupNotice, now: number): ShownNotice => ({ ...notice, until: notice.kind === "card" && notice.stays ? Infinity : now + SHOW_MS });

/**
 * The notices left at this time. Under the mouse none goes, and they get a few seconds
 * again; else those past their time go, however late the page is told (TOD-296).
 * The same list when nothing changes.
 */
export function noticesAt(notices: ShownNotice[], now: number, held: boolean): ShownNotice[] {
  if (held) return notices.some((n) => n.until < now + AFTER_MOUSE_MS) ? notices.map((n) => ({ ...n, until: Math.max(n.until, now + AFTER_MOUSE_MS) })) : notices;
  const kept = notices.filter((n) => n.until > now);
  return kept.length === notices.length ? notices : kept;
}

/** Notices shown one by one; the older ones are counted on one line (TOD-297). */
export const MAX_SHOWN = 5;

/** The latest notices, the older ones, and what the line above them says. */
export function groupNotices<T extends PopupNotice>(notices: T[]) {
  // « More »: changes the PR/MR watch only counted, there is nothing to show of them.
  const uncounted = notices.reduce((n, x) => n + (x.kind === "more" ? (x.count ?? 0) : 0), 0);
  const real = notices.filter((n) => n.kind !== "more");
  const older = real.slice(0, -MAX_SHOWN);
  return { latest: real.slice(-MAX_SHOWN), older, others: older.length + uncounted, uncounted, reminders: older.filter((n) => n.kind === "card" && n.stays).length };
}

let pending: PopupNotice[] = [];
let count = 0;

/** Sent again until the popup acknowledges them. */
function sendPending() {
  if (pending.length) emitTo(POPUP, POPUP_NOTICES, pending).catch(() => {});
}

export async function showInPopup(notices: PopupNotice[]) {
  if (!notices.length) return;
  pending = [...pending, ...notices];
  await invoke("open_pr_popup").catch(() => {});
  sendPending();
}

/** Takes away what is shown, reminders included, and what was waiting for it (TOD-299). */
export function clearPopup() {
  pending = [];
  if (isTauri) emitTo(POPUP, POPUP_CLEAR).catch(() => {});
}

/** What the cards have to say, each with an id of its own: one shown twice is two notices. */
export const cardNotices = (notices: Notice[]): CardNotice[] => notices.map((n) => ({ ...n, id: `card-${Date.now().toString(36)}-${count++}`, kind: "card" }));

/** Listens to the popup, in the main window: `openCard` for a click on a card's notice. */
export function usePopup(openCard: (boardId: string, cardId: string) => void) {
  const open = useRef(openCard);
  open.current = openCard;
  useEffect(() => {
    if (!isTauri) return;
    const offs = [
      listen(POPUP_READY, sendPending),
      listen<string[]>(POPUP_ACK, (e) => {
        pending = pending.filter((n) => !e.payload.includes(n.id));
      }),
      listen<string>(POPUP_OPEN, (e) => openExternal(e.payload)),
      listen<{ boardId: string; cardId: string }>(POPUP_OPEN_CARD, (e) => {
        open.current(e.payload.boardId, e.payload.cardId);
        invoke("show_main_window").catch(() => {});
      }),
    ];
    return () => offs.forEach((off) => off.then((f) => f()));
  }, []);
}
