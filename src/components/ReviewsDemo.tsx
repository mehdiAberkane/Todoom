import { useState } from "react";
import type { Board, Card } from "../types";
import type { BranchCi, Release, Repo, Review } from "../lib/reviews";
import { BranchCiLine, ReleaseLine, ReviewItem, ReviewSections } from "./ReviewsPanel";
import { MyWork } from "./MyWork";
import { DEFAULT_SETTINGS } from "../lib/store";

// Under `vite dev` in a browser, ?reviews-demo shows the PR/MR panel's lines in every state
// (TOD-117) and « Mon travail »'s project tiles (TOD-119), in either theme and density.

const at = "2026-12-01T14:02:00.000Z";
const repo: Repo = { forge: "github", host: "github.com", path: "mehdiAberkane/Todoom" };
const board = { id: "b", name: "Todoom", key: "TOD", columns: [], labels: [], createdAt: at, updatedAt: at } as Board;
const cards = [{ id: "c", title: "Carte", branch: "feat/TOD-117", columnId: "x" } as Card];
const review = (number: number, title: string, more: Partial<Review>): Review => ({
  number,
  title,
  url: `https://github.com/mehdiAberkane/Todoom/pull/${number}`,
  draft: false,
  branch: "",
  author: "mehdiAberkane",
  ci: "none",
  updatedAt: at,
  ...more,
});
const OPEN: Review[] = [
  review(31, "Couleur d'état sur chaque ligne du panneau", { ci: "failure", branch: "feat/TOD-117" }),
  review(30, "Replier « Terminé » du modèle simple", { ci: "running" }),
  review(29, "Export et instantanés depuis la commande", { ci: "success" }),
  review(28, "Bump vite from 7.1.0 to 7.2.0", { ci: "success", author: "dependabot" }),
  review(27, "Brouillon : schémas MCP stricts", { ci: "failure", draft: true }),
  review(26, "Sans CI", { ci: "none" }),
  review(25, "Bump symphonia from 0.5.5 to 0.6.1", { ci: "failure", author: "dependabot", bot: true }),
];
const MERGED: Review[] = [review(24, "Fold the Done column of a new simple board", { ci: "success", mergedAt: at })];
const RELEASES: Release[] = (["running", "success", "failure"] as const).map((state) => ({
  tag: "v0.20.0",
  state,
  url: "https://github.com/mehdiAberkane/Todoom/actions",
  startedAt: at,
  updatedAt: at,
}));
const MAIN: BranchCi[] = (["failure", "running", "success"] as const).map((state) => ({
  branch: "main",
  commit: "dfb350f",
  state,
  url: "https://github.com/mehdiAberkane/Todoom/actions",
  startedAt: at,
  updatedAt: at,
}));

// « Mon travail »: three projects, each with its open PR/MR and release.
const project = (id: string, name: string, key: string) =>
  ({ ...board, id, name, key, repo: `https://github.com/mehdiAberkane/${name}`, columns: [{ id: `${id}-todo`, name: "À faire" }] }) as Board;
const PROJECTS = [project("p1", "Todoom", "TOD"), project("p2", "Ongaku", "ONG"), project("p3", "Kanade", "KAN")];
const PROJECT_REVIEWS: Record<string, Review[]> = {
  "github:github.com/mehdiaberkane/todoom": [OPEN[0], OPEN[1], OPEN[2], OPEN[3]],
  "github:github.com/mehdiaberkane/ongaku": [OPEN[2], OPEN[3]],
  "github:github.com/mehdiaberkane/kanade": [],
};
const PROJECT_RELEASES: Record<string, Release | null> = {
  "github:github.com/mehdiaberkane/todoom": RELEASES[1],
  "github:github.com/mehdiaberkane/ongaku": RELEASES[0],
  "github:github.com/mehdiaberkane/kanade": RELEASES[2],
};

export function ReviewsDemo() {
  const root = document.documentElement;
  const [theme, setTheme] = useState(root.dataset.theme === "light" ? "light" : "dark");
  const [compact, setCompact] = useState(root.dataset.density === "compact");
  root.dataset.theme = theme;
  if (compact) root.dataset.density = "compact";
  else delete root.dataset.density;
  const none = () => {};
  return (
    <div className="reviews-demo">
      <div className="reviews-demo-tools">
        <strong>Panneau PR/MR et « Mon travail » : tous les états</strong>
        <button className="btn-ghost small" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
          Thème : {theme}
        </button>
        <button className="btn-ghost small" onClick={() => setCompact(!compact)}>
          Compact : {compact ? "oui" : "non"}
        </button>
      </div>
      <aside className="reviews-panel" aria-label="PR/MR">
        <ReviewSections open={OPEN} merged={MERGED} release={RELEASES[1]} main={MAIN[2]} repo={repo} board={board} cards={cards} onOpenCard={none} />
      </aside>
      <aside className="reviews-panel" aria-label="PR/MR, chaque ligne">
        {RELEASES.map((r) => (
          <ReleaseLine key={r.state} release={r} />
        ))}
        {MAIN.map((c) => (
          <BranchCiLine key={c.state} ci={c} />
        ))}
        <ul className="reviews-list">
          {OPEN.map((r) => (
            <ReviewItem key={r.number} review={r} repo={repo} board={board} cards={cards} onOpenCard={none} />
          ))}
        </ul>
        <h4 className="reviews-sub">Fusionnées</h4>
        <ul className="reviews-list merged">
          {MERGED.map((r) => (
            <ReviewItem key={r.number} review={r} repo={repo} board={board} cards={cards} onOpenCard={none} />
          ))}
        </ul>
      </aside>
      <MyWork
        boards={PROJECTS}
        cards={{}}
        settings={DEFAULT_SETTINGS}
        onSaveSettings={none}
        index={new Map()}
        comments={{}} history={{}}
        reviews={PROJECT_REVIEWS}
        releases={PROJECT_RELEASES}
        onOpen={none}
      />
    </div>
  );
}
