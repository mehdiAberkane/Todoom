import { useEffect, useState } from "react";
import { issueText } from "../lib/doctor";
import { t } from "../lib/i18n";
import type { IssueReason } from "../lib/validate";

const SHOWN_MS = 12_000;

/** Says a change wasn't written because the app couldn't read it back (TOD-181): nothing changed on the disk. */
/** « name\0fields »: a write merged with the disk's, where both had changed a field (TOD-226). */
function decidedText(field: string) {
  const [name, fields] = field.split("\u0000");
  return t("write.decided", { name, field: fields ?? "" });
}

/** « name\0board »: a move to another board given up, the card changed meanwhile (TOD-223). */
function movedText(field: string) {
  const [name, board] = field.split("\u0000");
  return t("move.changed", { name, board: board ?? "" });
}

/** What the toast says. */
function toastText(reason: IssueReason) {
  if (reason.code === "decided") return decidedText(reason.field ?? "");
  if (reason.code === "move_changed") return movedText(reason.field ?? "");
  return t("limit.refused", { why: issueText(reason) });
}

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
      <span>{toastText(shown.reason)}</span>
      <button className="icon-btn" onClick={() => setShown(null)} title={t("common.close")}>
        ✕
      </button>
    </div>
  );
}
