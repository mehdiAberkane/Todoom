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
const POPUP = "prpopup";

/** A notice about the board's cards, beside those of the PR/MR. */
export interface CardNotice extends Notice {
  id: string;
  kind: "card";
}
export type PopupNotice = PrNotice | CardNotice;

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
