import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { t, tn } from "../lib/i18n";
import { isTauri } from "../lib/backend";
import { POPUP_ACK, POPUP_CLEAR, POPUP_NOTICES, POPUP_OPEN, POPUP_OPEN_CARD, POPUP_READY, POPUP_TICK, groupNotices, noticesAt, shownFrom, type CardNotice, type PopupNotice, type ShownNotice } from "../lib/popup";
import { PR_MOVE } from "../lib/prWatcher";
import type { PrNotice } from "../lib/reviewWatch";

/**
 * The popup window, in the bottom right corner of the screen: the notices the main
 * window sends, each for 8 seconds (longer while the mouse is over them; a reminder
 * until it is closed). A click opens the PR/MR in the browser, or the card in Todoom.
 * The five latest are shown, the older ones counted on a line that unfolds them (TOD-297).
 * The window sizes itself to its notices and hides when none is left.
 */
export function PrPopupWindow({ demo }: { demo?: PopupNotice[] }) {
  const [notices, setNotices] = useState<ShownNotice[]>(() => (demo ?? []).map((n) => ({ ...n, until: Infinity })));
  /** In a browser only: the app says it itself. */
  const hovered = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const [unfolded, setUnfolded] = useState(false);
  const { latest, older, others, uncounted, reminders } = groupNotices(notices);
  // Nothing left to unfold: the next ones come folded.
  if (unfolded && !older.length) setUnfolded(false);

  useEffect(() => {
    if (!isTauri) return;
    const off = listen<PopupNotice[]>(POPUP_NOTICES, (e) => {
      setNotices((current) => {
        const known = new Set(current.map((n) => n.id));
        const fresh = e.payload.filter((n) => !known.has(n.id)).map((n) => shownFrom(n, Date.now()));
        return [...current, ...fresh];
      });
      emitTo("main", POPUP_ACK, e.payload.map((n) => n.id)).catch(() => {});
    });
    // Drawn at once, as below: a page asleep would put it off.
    const offClear = listen(POPUP_CLEAR, () => flushSync(() => setNotices([])));
    emitTo("main", POPUP_READY).catch(() => {});
    return () => {
      off.then((f) => f());
      offClear.then((f) => f());
    };
  }, []);

  // Old ones go, unless the mouse is over the popup. The app gives the time and says where
  // the mouse is: on a Mac, the page's own timers may have stopped (TOD-296). Drawn at once,
  // for the same reason: a page asleep would put it off.
  useEffect(() => {
    const at = (held: boolean) => flushSync(() => setNotices((current) => noticesAt(current, Date.now(), held)));
    if (!isTauri) {
      const id = window.setInterval(() => at(hovered.current), 500);
      return () => window.clearInterval(id);
    }
    const off = listen<boolean>(POPUP_TICK, (e) => at(e.payload));
    return () => {
      off.then((f) => f());
    };
  }, []);

  // The window follows its content (its whole height, even when it scrolls): sized and placed by the app, hidden when empty.
  useLayoutEffect(() => {
    if (!isTauri) return;
    const height = notices.length ? (root.current?.scrollHeight ?? 0) : 0;
    invoke("pr_popup_layout", { height }).catch(() => {});
  }, [notices, unfolded]);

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
      onMouseLeave={() => (hovered.current = false)}
    >
      {(notices.length > 1 || others > 0) && (
        <div className="pr-notice pr-group">
          {older.length > 0 ? (
            <button className="pr-others" onClick={() => setUnfolded(!unfolded)} aria-expanded={unfolded} title={t(unfolded ? "prPopup.fold" : "prPopup.unfold")}>
              <span aria-hidden="true">{unfolded ? "▾" : "▸"}</span> {tn("prPopup.others", others)}
              {reminders > 0 && `, ${tn("prPopup.withReminders", reminders)}`}
            </button>
          ) : (
            <span className="pr-others">{uncounted > 0 && t("prPopup.more", { count: uncounted })}</span>
          )}
          <button className="pr-close" onClick={() => setNotices([])}>
            {t("prPopup.closeAll")}
          </button>
        </div>
      )}
      {unfolded && uncounted > 0 && <div className="pr-notice pr-more">{t("prPopup.more", { count: uncounted })}</div>}
      {(unfolded ? [...older, ...latest] : latest).map((n) =>
        n.kind === "card" ? (
          <CardLine key={n.id} notice={n} onOpen={() => openCard(n)} onClose={() => dismiss(n.id)} />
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
              <span className="pr-kind">{n.kind.startsWith("release") ? "🏷" : n.kind.startsWith("plugin") ? "💬" : "⑂"} {t(`prPopup.${n.kind}`)}</span>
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
