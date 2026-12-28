import type { PopupNotice } from "../lib/popup";
import { PrPopupWindow } from "./PrPopupWindow";

/** Older ones, to be counted on one line. */
const OLD: PopupNotice[] = Array.from({ length: 16 }, (_, i) => ({ id: `old-${i}`, kind: "card", tone: "arrived", title: "Ticket dans « A verifier »", body: `TOD-${20 + i} · Un ticket de plus\nTodoom` }));

const DEMO: PopupNotice[] = [
  { id: "9", kind: "card", tone: "remind", title: "Rappel", body: "TOD-12 · Rappeler le client\nTodoom", stays: true, card: { boardId: "b", cardId: "z" } },
  { id: "10", kind: "card", tone: "due", title: "2 échéances aujourd'hui", body: "TOD-14 · Publier la version\nONG-3 · Répondre au retour" },
  { id: "11", kind: "card", tone: "arrived", title: "Ticket dans « A verifier »", body: "TOD-15 · Notifications en popup\nTodoom", card: { boardId: "b", cardId: "w" } },
  { id: "1", kind: "opened", repo: "mehdiAberkane/Todoom", number: "#61", title: "Notifications PR/MR en popup", author: "mehdiAberkane", url: "https://github.com/mehdiAberkane/Todoom/pull/61", card: "TOD-60" },
  { id: "2", kind: "ciFailed", repo: "mehdiAberkane/Todoom", number: "#5", title: "Bump typescript from 6.0.3 to 7.0.2", author: "dependabot", url: "https://github.com/mehdiAberkane/Todoom/pull/5", card: null },
  { id: "3", kind: "merged", repo: "mehdiAberkane/ongaku", number: "#31", title: "Listes automatiques supplémentaires et taille réglable", author: "mehdiAberkane", url: "https://github.com/mehdiAberkane/ongaku/pull/31", card: "ONG-31", merge: { outcome: "propose", column: "A verifier", columnId: "c", boardId: "b", cardId: "x" } },
  { id: "7", kind: "merged", repo: "mehdiAberkane/Todoom", number: "#62", title: "Carte déplacée quand sa PR/MR est fusionnée", author: "mehdiAberkane", url: "https://github.com/mehdiAberkane/Todoom/pull/62", card: "TOD-69", merge: { outcome: "held", column: "A verifier", columnId: "c", boardId: "b", cardId: "y", heldBy: "PC-Main · Claude (todoom-dev)" } },
  { id: "5", kind: "releaseStarted", repo: "mehdiAberkane/Todoom", number: "v0.16.2", title: "", author: "", url: "https://github.com/mehdiAberkane/Todoom/actions", card: null },
  { id: "6", kind: "releasePublished", repo: "mehdiAberkane/Todoom", number: "v0.16.1", title: "", author: "", url: "https://github.com/mehdiAberkane/Todoom/releases/tag/v0.16.1", card: null },
  { id: "8", kind: "mainFailed", repo: "mehdiAberkane/Todoom", number: "main c07a0d2", title: "", author: "", url: "https://github.com/mehdiAberkane/Todoom/actions", card: null },
  { id: "4", kind: "more", repo: "", number: "", title: "", author: "", url: "", card: null, count: 2 },
];

/** Under `vite dev`, ?prpopup-demo shows the popup with sample notices. */
export const PrPopupDemo = () => <PrPopupWindow demo={[...OLD, ...DEMO]} />;
