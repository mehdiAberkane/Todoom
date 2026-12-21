import { useEffect, useState } from "react";
import { backend } from "../lib/backend";
import { TRASH_KEEP_DAYS, trashExpiry, type TrashEntry } from "../lib/localTrash";
import { formatSize } from "../lib/attachments";
import { t } from "../lib/i18n";
import { DangerButton } from "./ui";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const day = (d: Date) => d.toLocaleDateString(undefined, { dateStyle: "medium" });

/**
 * The local trash (TOD-260): what was deleted for good from the data folder, kept
 * on this computer for 30 days, attached files included. Restore one, or empty it.
 */
export function LocalTrashSection({ onRestored }: { onRestored: () => void }) {
  const [list, setList] = useState<TrashEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const refresh = () =>
    backend
      .listLocalTrash()
      .then(setList)
      .catch((e) => setMessage({ text: String(e), error: true }));
  useEffect(() => {
    refresh();
  }, []);

  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ text: await work() });
    } catch (e) {
      setMessage({ text: t("localTrash.failed", { error: String(e) }), error: true });
    } finally {
      setBusy(false);
      refresh();
    }
  };
  const restore = (e: TrashEntry) =>
    run(async () => {
      const r = await backend.restoreLocalTrash(e.name);
      onRestored();
      return t("localTrash.restored", { label: r.label });
    });
  const empty = () =>
    run(async () => {
      await backend.emptyLocalTrash();
      return t("localTrash.emptied");
    });
  const total = (list ?? []).reduce((n, e) => n + e.size, 0);

  return (
    <section className="settings-section">
      <h2>{t("localTrash.title")}</h2>
      <p className="muted">{t("localTrash.intro", { days: TRASH_KEEP_DAYS })}</p>
      {message && <p className={message.error ? "check-failed" : "hint"}>{message.text}</p>}
      {list && !list.length && <p className="muted">{t("localTrash.none")}</p>}
      {list && list.length > 0 && (
        <>
          <ul className="snapshot-list local-trash-list">
            {list.map((e) => (
              <li key={e.name}>
                <span className="local-trash-label" title={e.paths.join("\n")}>
                  {e.label}
                </span>
                <span className="muted" title={t("localTrash.expires", { day: day(trashExpiry(e.deletedAt)) })}>
                  {when(e.deletedAt)} · {[e.by.host, e.by.agent].filter(Boolean).join(" / ")}
                </span>
                <span className="muted snapshot-size">{formatSize(Math.max(1024, e.size))}</span>
                <button className="btn-ghost small" disabled={busy} onClick={() => restore(e)} title={t("localTrash.restoreTitle")}>
                  {t("localTrash.restore")}
                </button>
              </li>
            ))}
          </ul>
          <div className="settings-row">
            <span className="muted">{t("localTrash.total", { count: list.length, size: formatSize(Math.max(1024, total)) })}</span>
            <DangerButton className="small" onConfirm={empty} confirmLabel={t("localTrash.emptyQ")} title={t("localTrash.emptyTitle")}>
              {t("localTrash.empty")}
            </DangerButton>
          </div>
        </>
      )}
    </section>
  );
}
