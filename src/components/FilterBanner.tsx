import { useEffect, useState } from "react";
import { t, tn } from "../lib/i18n";

/** Read out once typing in the search has paused, not at each letter. */
const QUIET_MS = 800;

/** Under the board's title while a filter is on (TOD-301): how many cards it hides, which filter it is, and the way out. */
export function FilterBanner({ hidden, total, names, onClear }: { hidden: number; total: number; names: string[]; onClear: () => void }) {
  const count = hidden ? tn("board.filterHides", hidden, { total }) : t("board.filterHidesNone");
  const text = `${t("board.filterOn")} ${count}`;
  const [spoken, setSpoken] = useState("");
  useEffect(() => {
    const id = window.setTimeout(() => setSpoken(text), QUIET_MS);
    return () => window.clearTimeout(id);
  }, [text]);
  const asked = names.join(" · ");
  return (
    <div className="filter-banner" title={t("board.filterSaved")}>
      <span aria-hidden="true">⚠</span>
      <strong>{text}</strong>
      <span className="filter-banner-names" title={asked}>
        {asked}
      </span>
      <button onClick={onClear}>{t("board.clearFilters")}</button>
      <span className="sr-only" role="status">
        {spoken}
      </span>
    </div>
  );
}
