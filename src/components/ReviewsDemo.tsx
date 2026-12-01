import { useState } from "react";
import type { Board, Card } from "../types";
import type { BranchCi, Release, Repo, Review } from "../lib/reviews";
import { BranchCiLine, ReleaseLine, ReviewItem } from "./ReviewsPanel";

// Under `vite dev` in a browser, ?reviews-demo shows the PR/MR panel's lines in every state
// (TOD-117), in either theme and density, to look at their colours.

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
        <strong>Panneau PR/MR : tous les états</strong>
        <button className="btn-ghost small" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
          Thème : {theme}
        </button>
        <button className="btn-ghost small" onClick={() => setCompact(!compact)}>
          Compact : {compact ? "oui" : "non"}
        </button>
      </div>
      <aside className="reviews-panel" aria-label="PR/MR">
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
    </div>
  );
}
