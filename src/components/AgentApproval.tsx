import { useEffect, useState } from "react";
import type { Board, Card, CardComment } from "../types";
import { t } from "../lib/i18n";
import { backend } from "../lib/backend";
import { approvalFingerprint, approvalState, approve, parseApprovals, revoke, type ApprovalState } from "../lib/agentApproval";
import { columnRole } from "../lib/links";

/**
 * Approving a card for the Python agent of this computer (TOD-261): it takes only the
 * cards approved here, as they are. Shown on a card of an « En cours » column, or one
 * approved already; not where no agent runs (todoom serve). `card`: as it is written,
 * not the window's draft: that is what the agent reads, with its comments.
 */
export function AgentApproval({ card, comments, board, cardRef }: { card: Card; comments: CardComment[]; board: Board; cardRef?: string | null }) {
  const [state, setState] = useState<ApprovalState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const read = backend.agentApprovals;
  const save = backend.saveAgentApprovals;

  useEffect(() => {
    let live = true;
    if (!read) return;
    void Promise.all([read(), approvalFingerprint(card, comments, board.description)]).then(
      ([text, fp]) => live && setState(approvalState(parseApprovals(text), card.id, fp)),
      (e) => live && setError(String(e)),
    );
    return () => {
      live = false;
    };
  }, [read, card, comments, board.description]);

  const column = board.columns.find((c) => c.id === card.columnId);
  if (!read || !save || state === null || (state === "none" && (!column || columnRole(column) !== "doing"))) return error ? <p className="approval-error">{error}</p> : null;

  const change = async (approved: boolean) => {
    try {
      const fp = await approvalFingerprint(card, comments, board.description);
      const file = parseApprovals(await read());
      await save(JSON.stringify(approved ? approve(file, card.id, fp, new Date().toISOString(), cardRef ?? undefined) : revoke(file, card.id), null, 2));
      setState(approved ? "approved" : "none");
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <>
      <h4>{t("approval.title")}</h4>
      <p className={`approval-${state}`}>{t(`approval.${state}`)}</p>
      <div className="claim-row">
        {state === "approved" ? (
          <button className="btn-ghost small" onClick={() => void change(false)}>
            {t("approval.revoke")}
          </button>
        ) : (
          <button className="btn-ghost small" onClick={() => void change(true)} title={t("approval.approveTitle")}>
            {t("approval.approve")}
          </button>
        )}
      </div>
      {error && <p className="approval-error">{error}</p>}
    </>
  );
}
