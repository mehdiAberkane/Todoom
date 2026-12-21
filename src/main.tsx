import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import "./App.css";
import "./themes.css";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { isTauri } from "./lib/backend";
import { getLang, loadTexts } from "./lib/i18n";
import { followStoredAppearance } from "./lib/theme";
import { refuseStrayDrops } from "./lib/strayDrops";
import { getCurrentWindow } from "@tauri-apps/api/window";

refuseStrayDrops(window);

// The same page serves the main window, the small quick capture one and the popup: each
// loads only its own part (TOD-252).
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

const Shown = lazy(async () => {
  if (import.meta.env.DEV && reviewsDemo) return { default: (await import("./components/ReviewsDemo")).ReviewsDemo };
  if (import.meta.env.DEV && demo) return { default: (await import("./components/PrPopupDemo")).PrPopupDemo };
  if (prPopup) return { default: (await import("./components/PrPopupWindow")).PrPopupWindow };
  if (capture) return { default: (await import("./components/CaptureWindow")).CaptureWindow };
  const [{ default: App }, { ZoomIndicator }] = await Promise.all([import("./App"), import("./components/ZoomIndicator")]);
  return {
    default: () => (
      <>
        <App />
        <ZoomIndicator />
      </>
    ),
  };
});

// The texts first: nothing is drawn without them. Unreadable, their keys show rather than nothing.
loadTexts(getLang())
  .catch(() => {})
  .then(() =>
    ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
      <React.StrictMode>
        <ErrorBoundary>
          <Suspense fallback={null}>
            <Shown />
          </Suspense>
        </ErrorBoundary>
      </React.StrictMode>,
    ),
  );
