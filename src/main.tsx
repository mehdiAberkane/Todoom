import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ZoomIndicator } from "./components/ZoomIndicator";
import { CaptureWindow } from "./components/CaptureWindow";
import { PrPopupWindow } from "./components/PrPopupWindow";
import { ReviewsDemo } from "./components/ReviewsDemo";
import type { PopupNotice } from "./lib/popup";
import { isTauri } from "./lib/backend";
import { followStoredAppearance } from "./lib/theme";
import { refuseStrayDrops } from "./lib/strayDrops";
import { getCurrentWindow } from "@tauri-apps/api/window";

refuseStrayDrops(window);

// The same page serves the main window, the small quick capture one and the popup.
const label = isTauri ? getCurrentWindow().label : "";
const capture = label === "capture";
if (capture) document.documentElement.classList.add("capture-page");
// Under `vite dev` in a browser, ?prpopup-demo shows the popup with sample notices.
const demo = import.meta.env.DEV && !isTauri && new URLSearchParams(location.search).has("prpopup-demo");
const prPopup = label === "prpopup" || demo;
// ?reviews-demo shows the PR/MR panel's lines in every state (TOD-117).
const reviewsDemo = import.meta.env.DEV && !isTauri && new URLSearchParams(location.search).has("reviews-demo");
if (prPopup) document.documentElement.classList.add("prpopup-page");
// The small windows look like the main one (TOD-132), which keeps its appearance in their shared storage.
if (capture || prPopup) followStoredAppearance();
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

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      {reviewsDemo ? (
        <ReviewsDemo />
      ) : prPopup ? (
        <PrPopupWindow demo={demo ? DEMO : undefined} />
      ) : capture ? (
        <CaptureWindow />
      ) : (
        <>
          <App />
          <ZoomIndicator />
        </>
      )}
    </ErrorBoundary>
  </React.StrictMode>,
);
