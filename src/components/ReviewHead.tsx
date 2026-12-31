import { useLayoutEffect, useRef, useState } from "react";
import type { Card, CardComment } from "../types";
import { lastReport } from "../lib/handedBack";
import { mrLabel, webUrl } from "../lib/dev";
import { openExternal } from "../lib/open";
import { formatDateTime } from "../lib/utils";
import { t } from "../lib/i18n";
import { Markdown } from "./Markdown";
import { CiMark, useCiOf } from "./PrCi";

/** At the top of a card to review (TOD-330): the agent's last report, the PR and its CI. */
export function ReviewHead({ card, comments }: { card: Card; comments: CardComment[] }) {
  const report = lastReport(comments);
  const ci = useCiOf(card);
  const text = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  // Whether the report is cut: only then is there more to show.
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = text.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 4);
  }, [report?.text, open]);
  if (!report && !card.mergeRequest) return null;
  const mr = card.mergeRequest;
  return (
    <section className="review-head" aria-label={t("reviewHead.title")}>
      <header>
        <strong>{t("reviewHead.title")}</strong>
        {report && (
          <span className="muted">
            {[report.author.agent, report.author.host].filter(Boolean).join(" · ")} · {formatDateTime(report.createdAt)}
          </span>
        )}
        {mr && (
          <span className="review-pr">
            <button className={`badge badge-mr mr-${mr.state} badge-link`} disabled={!webUrl(mr.url)} onClick={() => openExternal(mr.url)} title={t("card.mrOpen", { label: mrLabel(mr.url), state: t(`mr.${mr.state}`) })}>
              ⑂ {mrLabel(mr.url)} {t(`mr.${mr.state}`)}
            </button>
            <CiMark ci={ci} all />
          </span>
        )}
      </header>
      {report ? (
        <>
          <div ref={text} className={`review-report ${open ? "open" : ""} ${long && !open ? "cut" : ""}`}>
            <Markdown text={report.text} />
          </div>
          {long && (
            <button className="link" onClick={() => setOpen((o) => !o)}>
              {open ? t("reviewHead.less") : t("reviewHead.more")}
            </button>
          )}
        </>
      ) : (
        <p className="muted">{t("reviewHead.none")}</p>
      )}
    </section>
  );
}
