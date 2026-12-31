import { createContext, useContext } from "react";
import type { Card } from "../types";
import type { CiState } from "../lib/reviews";
import { ciOf } from "../lib/handedBack";
import { t } from "../lib/i18n";
import { Spinner } from "./ui";

/** The CI of every open PR/MR the watch read last, for any tile or window (TOD-330). */
export const PrCi = createContext<ReadonlyMap<string, CiState>>(new Map());

export const useCiOf = (card: Pick<Card, "mergeRequest">): CiState => ciOf(card, useContext(PrCi));

/** What the CI of a PR says: only a failure or a run under way, unless all of it is asked for. */
export function CiMark({ ci, all = false }: { ci: CiState; all?: boolean }) {
  if (ci === "none" || (ci === "success" && !all)) return null;
  return (
    <span className={`ci-mark status-${ci}`} title={t(`reviews.ci.${ci}`)}>
      <span className="ci">{ci === "running" ? <Spinner /> : ci === "failure" ? "✕" : "✓"}</span>
      {all && ` ${t(`reviews.ci.${ci}`)}`}
    </span>
  );
}
