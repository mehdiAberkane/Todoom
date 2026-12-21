import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { t } from "../lib/i18n";
import { isTauri } from "../lib/backend";
import { POPUP_ACK, POPUP_NOTICES, POPUP_OPEN, POPUP_OPEN_CARD, POPUP_READY, type CardNotice, type PopupNotice } from "../lib/popup";
import { PR_MOVE } from "../lib/prWatcher";
import type { PrNotice } from "../lib/reviewWatch";

const SHOW_MS = 8_000;

/**
 * The popup window, in the bottom right corner of the screen: the notices the main
 * window sends, each for 8 seconds (longer while the mouse is over them; a reminder
 * until it is closed). A click opens the PR/MR in the browser, or the card in Todoom.
 * The window sizes itself to its notices and hides when none is left.
 */
export function PrPopupWindow({ demo }: { demo?: PopupNotice[] }) {
  const [notices, setNotices] = useState<(PopupNotice & { until: number })[]>(() => (demo ?? []).map((n) => ({ ...n, until: Infinity })));
  const hovered = useRef(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isTauri) return;
    const off = listen<PopupNotice[]>(POPUP_NOTICES, (e) => {
      setNotices((current) => {
        const known = new Set(current.map((n) => n.id));
        const fresh = e.payload.filter((n) => !known.has(n.id)).map((n) => ({ ...n, until: n.kind === "card" && n.stays ? Infinity : Date.now() + SHOW_MS }));
        return [...current, ...fresh];
      });
      emitTo("main", POPUP_ACK, e.payload.map((n) => n.id)).catch(() => {});
    });
    emitTo("main", POPUP_READY).catch(() => {});
    return () => {
      off.then((f) => f());
    };
  }, []);

  // Old ones go, unless the mouse is over the popup.
  useEffect(() => {
    const id = window.setInterval(() => {
      if (hovered.current) return;
      setNotices((current) => {
        const kept = current.filter((n) => n.until > Date.now());
        return kept.length === current.length ? current : kept;
      });
    }, 500);
    return () => window.clearInterval(id);
  }, []);

  // The window follows its content: sized and placed by the app, hidden when empty.
  useLayoutEffect(() => {
    if (!isTauri) return;
    const height = notices.length ? Math.ceil(root.current?.getBoundingClientRect().height ?? 0) : 0;
    invoke("pr_popup_layout", { height }).catch(() => {});
  }, [notices]);

  const dismiss = (id: string) => setNotices((current) => current.filter((n) => n.id !== id));
  // « Move to A verifier »: the main window moves the card; the notice says it is done.
  const moveCard = (n: PrNotice) => {
    if (!n.merge) return;
    if (isTauri) emitTo("main", PR_MOVE, { boardId: n.merge.boardId, cardId: n.merge.cardId, columnId: n.merge.columnId }).catch(() => {});
    setNotices((current) => current.map((x) => (x.id === n.id && x.kind !== "card" && x.merge ? { ...x, merge: { ...x.merge, outcome: "moved" as const } } : x)));
  };
  const open = (n: PrNotice) => {
    if (n.url && isTauri) emitTo("main", POPUP_OPEN, n.url).catch(() => {});
    dismiss(n.id);
  };
  const openCard = (n: CardNotice) => {
    if (n.card && isTauri) emitTo("main", POPUP_OPEN_CARD, n.card).catch(() => {});
    dismiss(n.id);
  };

  return (
    <div
      ref={root}
      className="pr-popup"
      onMouseEnter={() => (hovered.current = true)}
      onMouseLeave={() => {
        hovered.current = false;
        // Left: the remaining ones get a few seconds again.
        setNotices((current) => current.map((n) => ({ ...n, until: Math.max(n.until, Date.now() + 3_000) })));
      }}
    >
      {notices.map((n) =>
        n.kind === "card" ? (
          <CardLine key={n.id} notice={n} onOpen={() => openCard(n)} onClose={() => dismiss(n.id)} />
        ) : n.kind === "more" ? (
          <div key={n.id} className="pr-notice pr-more">
            <span>{t("prPopup.more", { count: n.count ?? 0 })}</span>
            <button className="pr-close" onClick={() => dismiss(n.id)} title={t("prPopup.close")}>
              ✕
            </button>
          </div>
        ) : (
          <div key={n.id} className={`pr-notice pr-${n.kind}`} role="button" tabIndex={0}
            onClick={() => open(n)}
            onKeyDown={(e) => {
              // The notice itself, not its buttons: they answer to their own keys.
              if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
              e.preventDefault();
              open(n);
            }}
            title={t("prPopup.open")}
          >
            <div className="pr-notice-head">
              <span className="pr-kind">{n.kind.startsWith("release") ? "🏷" : "⑂"} {t(`prPopup.${n.kind}`)}</span>
              <span className="pr-repo">{n.repo}</span>
              <button
                className="pr-close"
                onClick={(e) => {
                  e.stopPropagation();
                  dismiss(n.id);
                }}
                title={t("prPopup.close")}
              >
                ✕
              </button>
            </div>
            <div className="pr-notice-title">
              <span className="pr-number">{n.number}</span> {n.title}
            </div>
            {(n.author || n.card) && (
              <div className="pr-notice-meta">
                {n.author}
                {n.card && <span className="pr-card"> · {n.card}</span>}
              </div>
            )}
            {n.merge && <MergeLine notice={n} onMove={() => moveCard(n)} />}
          </div>
        ),
      )}
    </div>
  );
}

/** What the cards have to say (TOD-212): a reminder, a due date, a card arrived in a column, the inbox. */
function CardLine({ notice, onOpen, onClose }: { notice: CardNotice; onOpen: () => void; onClose: () => void }) {
  const [first, ...rest] = notice.body.split("\n");
  return (
    <div
      className={`pr-notice note-${notice.tone}`}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
        e.preventDefault();
        onOpen();
      }}
      title={notice.card ? t("prPopup.openCard") : t("prPopup.close")}
    >
      <div className="pr-notice-head">
        <span className="pr-kind note-title">{notice.title}</span>
        <button
          className="pr-close"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          title={t("prPopup.close")}
        >
          ✕
        </button>
      </div>
      <div className="pr-notice-title">{first}</div>
      {rest.length > 0 && <div className="pr-notice-meta note-lines">{rest.join("\n")}</div>}
    </div>
  );
}

/** Under a merged one: its card moved, held by someone, or a button to move it (TOD-69). */
function MergeLine({ notice, onMove }: { notice: PrNotice; onMove: () => void }) {
  const m = notice.merge!;
  if (m.outcome === "moved") return <div className="pr-merge">→ {t("prPopup.movedTo", { column: m.column })}</div>;
  if (m.outcome === "held") return <div className="pr-merge">{t("prPopup.held", { who: m.heldBy ?? "?" })}</div>;
  return (
    <div className="pr-merge">
      <button
        className="pr-move"
        onClick={(e) => {
          e.stopPropagation();
          onMove();
        }}
      >
        {t("prPopup.moveTo", { column: m.column })}
      </button>
    </div>
  );
}
