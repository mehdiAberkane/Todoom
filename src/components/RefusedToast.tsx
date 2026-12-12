import { useEffect, useState } from "react";
import { issueText } from "../lib/doctor";
import { t } from "../lib/i18n";
import type { IssueReason } from "../lib/validate";

const SHOWN_MS = 12_000;

/** Says a change wasn't written because the app couldn't read it back (TOD-181): nothing changed on the disk. */
export function RefusedToast({ refused }: { refused: { reason: IssueReason } | null }) {
  const [shown, setShown] = useState(refused);
  useEffect(() => {
    setShown(refused);
    const timer = window.setTimeout(() => setShown(null), SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [refused]);
  if (!shown) return null;
  return (
    <div className="undo-toast" role="alert">
      <span>{t("limit.refused", { why: issueText(shown.reason) })}</span>
      <button className="icon-btn" onClick={() => setShown(null)} title={t("common.close")}>
        ✕
      </button>
    </div>
  );
}
