import { useEffect, useState, type ReactNode } from "react";
import { DEFAULT_KEEP, MAX_KEEP, MIN_KEEP, parseName, type SnapshotInfo } from "../lib/snapshots";
import { prune, restoreSnapshot, takeSnapshot } from "../lib/snapshotter";
import { backend } from "../lib/backend";
import { formatDue } from "../lib/utils";
import { formatSize } from "../lib/attachments";
import { t } from "../lib/i18n";
import { DangerButton } from "./ui";

/** The snapshots of the data folder kept on this computer: how many, made when, and putting one back. */
export function SnapshotsSection({
  keep,
  onKeep,
  onRestored,
  onChanged,
  keepMark,
}: {
  keep: number | undefined;
  onKeep: (n: number) => void;
  onRestored: () => void;
  /** A snapshot was made, restored or removed. */
  onChanged: () => void;
  /** Shown next to the number kept when this computer holds it (TOD-121). */
  keepMark?: ReactNode;
}) {
  const kept = Math.max(MIN_KEEP, keep ?? DEFAULT_KEEP);
  // What is being typed: « 10 » goes through « 1 », which is no valid number to keep.
  const [typed, setTyped] = useState<string | null>(null);
  const valid = (text: string) => Math.min(MAX_KEEP, Math.max(MIN_KEEP, Math.floor(Number(text)) || kept));
  const keepTyped = () => {
    const n = typed === null ? kept : valid(typed);
    setTyped(null);
    if (n !== keep && typed !== null) onKeep(n);
    prune(n)
      .then(refresh)
      .catch((e) => setMessage({ text: t("snapshots.failed", { error: String(e) }), error: true }));
  };
  const [list, setList] = useState<SnapshotInfo[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const refresh = () =>
    backend
      .listSnapshots()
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
      setMessage({ text: t("snapshots.failed", { error: String(e) }), error: true });
    } finally {
      setBusy(false);
      refresh();
      onChanged();
    }
  };

  const takeNow = () =>
    run(async () => ((await takeSnapshot("manual", kept)) ? t("snapshots.taken") : t("snapshots.pending")));
  const restore = (name: string) =>
    run(async () => {
      const r = await restoreSnapshot(name, kept);
      onRestored();
      const done = t("snapshots.restored", { written: r.written, removed: r.removed });
      if (!r.skipped.length) return done;
      const shown = r.skipped.slice(0, 5).join(", ") + (r.skipped.length > 5 ? "…" : "");
      return `${done} ${t("snapshots.skipped", { count: r.skipped.length, files: shown })}`;
    });

  return (
    <section className="settings-section">
      <h2>{t("snapshots.title")}</h2>
      <p className="muted">{t("snapshots.intro")}</p>
      <div className="settings-row">
        <label className="menu-limit snapshots-keep">
          {t("snapshots.keep")}
          <input
            type="number"
            min={MIN_KEEP}
            max={MAX_KEEP}
            value={typed ?? kept}
            onChange={(e) => setTyped(e.target.value)}
            onBlur={keepTyped}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
        </label>
        {keepMark}
        <button className="btn-ghost" disabled={busy} onClick={takeNow}>
          {t("snapshots.takeNow")}
        </button>
      </div>
      <p className="hint">{t("snapshots.keepMin", { n: MIN_KEEP })}</p>
      {message && <p className={message.error ? "check-failed" : "hint"}>{message.text}</p>}
      {list && !list.length && <p className="muted">{t("snapshots.none")}</p>}
      {list && list.length > 0 && (
        <ul className="snapshot-list">
          {list.map((s) => {
            const { kind, day, time } = parseName(s.name);
            return (
              <li key={s.name}>
                <span className="snapshot-date">
                  {formatDue(day)}
                  {time ? ` ${time}` : ""}
                </span>
                <span className="muted">{t(`snapshots.kind.${kind}`)}</span>
                <span className="muted snapshot-size">{formatSize(Math.max(1024, s.size))}</span>
                <DangerButton className="small" onConfirm={() => restore(s.name)} confirmLabel={t("snapshots.restoreQ")} title={t("snapshots.restoreTitle")}>
                  {t("snapshots.restore")}
                </DangerButton>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
