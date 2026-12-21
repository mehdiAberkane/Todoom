// Watches the repositories of the boards while Todoom runs (even minimized) and
// sends what changed to the PR/MR popup window: every 2 minutes while something
// can happen soon, every 10 otherwise, and at once on coming back to Todoom
// (nextLookDelay). One gh or glab launch per repository and per look.
import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type { AppSettings, Board, Card } from "../types";
import { backend, isTauri } from "./backend";
import { showInPopup } from "./popup";
import { parseReviews, sameUrl, type Release, type Review } from "./reviews";
import {
  allowed,
  boardRepos,
  BACK_LOOK_AFTER_MS,
  freshOutcomes,
  nextLookDelay,
  noticesOf,
  reviewEvents,
  reviewNotifySettings,
  watchedRepos,
  type MergeOutcome,
  type NoticeEvent,
  settle,
  type Seen,
} from "./reviewWatch";
import type { Settling } from "./settling";

/** Popup → main: move a merged one's card, as offered (TOD-69). */
export const PR_MOVE = "todoom://pr-move";

// What was last seen of each repository, on this computer only (not in Drive).
const SEEN_KEY = "todoom-pr-seen";
function readSeen(): Record<string, Seen> {
  try {
    return JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}");
  } catch {
    return {};
  }
}
function writeSeen(seen: Record<string, Seen>) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
  } catch {
    /* at worst, the next look starts over without reporting */
  }
}

/**
 * The repositories this computer may read. Before TOD-244 none was asked: those already
 * watched here then stay so, the others are asked in the panel or the settings.
 */
async function allowedRepos(seen: Record<string, Seen>): Promise<Record<string, boolean>> {
  const choices = await backend.forgeRepos();
  if (choices) return choices;
  await backend.setForgeRepos(Object.keys(seen), true);
  return (await backend.forgeRepos()) ?? {};
}

/** What the watch asks the main window to write (TOD-69). */
export interface MergeHandlers {
  /** This computer's name, as in the claims of cards. */
  host: () => string;
  /** Reads the folder again: the boards and cards as they are now, null when it couldn't (TOD-113). */
  fresh: () => Promise<{ boards: Board[]; cards: Record<string, Card[]> } | null>;
  /** The cards whose PR/MR was merged or closed: their state, and the move when the board says so. */
  apply: (outcomes: (MergeOutcome & { board: Board })[]) => void;
  /** « Move to A verifier » clicked in the popup. */
  move: (boardId: string, cardId: string, columnId: string) => void;
}

export function usePrWatch(ready: boolean, boards: Board[], cards: Record<string, Card[]>, settings: AppSettings, merge?: MergeHandlers) {
  // Read at each look, so the 2 minute rhythm isn't restarted by every edit.
  const latest = useRef({ boards, cards, settings, merge });
  latest.current = { boards, cards, settings, merge };
  // The open PR/MR and the release of each repository at the last look, by "forge:host/path", for « Mon travail ».
  const [openReviews, setOpenReviews] = useState<Record<string, Review[]>>({});
  const [releases, setReleases] = useState<Record<string, Release | null>>({});
  const repoKeys = boardRepos(boards)
    .map((w) => w.key)
    .join(" ");

  useEffect(() => {
    if (!isTauri) return;
    const off = listen<{ boardId: string; cardId: string; columnId: string }>(PR_MOVE, (e) => latest.current.merge?.move(e.payload.boardId, e.payload.cardId, e.payload.columnId));
    return () => {
      off.then((f) => f());
    };
  }, []);

  useEffect(() => {
    if (!isTauri || !ready || !repoKeys) return;
    let busy = false;
    let stopped = false;
    let timer: number | undefined;
    let lastLook = 0;
    // The open ones and the release of each repository at its last successful look: they set the pace.
    const known: Record<string, Review[]> = {};
    const building: Record<string, boolean> = {};
    // The cards of each repository waiting to be written (TOD-194), forgotten when Todoom closes.
    const waiting: Record<string, Settling> = {};
    // Since when Todoom is not the application in front (null: it is).
    let awaySince: number | null = document.hasFocus() ? null : Date.now();
    const look = async () => {
      if (busy) return;
      busy = true;
      lastLook = Date.now();
      try {
        const { boards, cards, settings, merge } = latest.current;
        const seen = readSeen();
        const events: NoticeEvent[] = [];
        const read: Record<string, Review[]> = {};
        const readReleases: Record<string, Release | null> = {};
        // Hosts and repositories allowed on this computer, read at each look: an answer given in the panel counts at once.
        const hosts = await backend.forgeHosts().catch(() => ({}));
        const repos = await allowedRepos(seen).catch(() => ({}));
        for (const w of watchedRepos(boards, hosts, repos)) {
          try {
            // One gh or glab launched per repository: the open ones, the recently merged ones and the release together.
            const sets = parseReviews(w.repo.forge, await backend.listReviews(w.repo.forge, w.repo.host, w.repo.path), Date.now(), w.repo.host);
            read[w.key] = sets.open;
            readReleases[w.key] = sets.release;
            known[w.key] = sets.open;
            building[w.key] = sets.release?.state === "running" || sets.main?.state === "running";
            const result = reviewEvents(seen[w.key], sets.open, sets.merged, sets.release, sets.main);
            seen[w.key] = result.next;
            const boardCards = boards.flatMap((b) => cards[b.id] ?? []);
            // The cards of every board on this repository whose PR/MR was merged or closed,
            // as they are now: gh took a while, an agent may have moved them meanwhile (TOD-113).
            const outcomes = merge ? await freshOutcomes(merge.fresh, w.key, sets, merge.host(), { boards, cards }) : [];
            const settled = settle(outcomes, waiting[w.key] ?? {}, Date.now());
            waiting[w.key] = settled.waiting;
            if (settled.write.length) latest.current.merge?.apply(settled.write);
            for (const e of allowed(result.events, reviewNotifySettings(settings))) {
              const m = "review" in e ? outcomes.find((o) => sameUrl(o.review.url, e.review.url)) : undefined;
              // Its card will be moved in a few minutes: said then, once it is true, as if merged at that look.
              if (m?.outcome === "moved" && settled.waiting[m.card.id]) {
                result.next.merged = result.next.merged.filter((u) => u !== m.review.url);
                continue;
              }
              events.push({ ...e, repo: w.repo, board: m?.board ?? w.board, cards: boardCards, ...(m ? { merge: m } : {}) });
            }
          } catch {
            // gh or glab missing, signed out, offline: the panel says why; nothing is reported here.
          }
        }
        writeSeen(seen);
        if (Object.keys(read).length) {
          setOpenReviews((current) => ({ ...current, ...read }));
          setReleases((current) => ({ ...current, ...readReleases }));
        }
        if (!events.length) return;
        await showInPopup(noticesOf(events, Date.now().toString(36)));
      } finally {
        busy = false;
      }
    };
    // Each look sets when the next one comes (nextLookDelay).
    const schedule = (delay: number) => {
      window.clearTimeout(timer);
      if (!stopped) timer = window.setTimeout(run, delay);
    };
    const run = async () => {
      await look();
      schedule(nextLookDelay(Object.values(known).flat(), awaySince, Date.now(), Object.values(building).some(Boolean) || Object.values(waiting).some((w) => Object.keys(w).length > 0)));
    };
    const onBack = () => {
      awaySince = null;
      if (Date.now() - lastLook >= BACK_LOOK_AFTER_MS) run();
    };
    const onAway = () => {
      awaySince ??= Date.now();
    };
    const onVisibility = () => (document.visibilityState === "visible" ? onBack() : onAway());
    window.addEventListener("focus", onBack);
    window.addEventListener("blur", onAway);
    document.addEventListener("visibilitychange", onVisibility);
    run();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      window.removeEventListener("focus", onBack);
      window.removeEventListener("blur", onAway);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [ready, repoKeys]);
  return { openReviews, releases };
}
