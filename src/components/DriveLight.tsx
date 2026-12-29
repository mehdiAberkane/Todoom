import { useCallback, useEffect, useRef, useState } from "react";
import type { Presence } from "../types";
import { backend } from "../lib/backend";
import { DRIVE_LOOK_MS, driveState, lastSeen, look, NO_MEMORY, remembered, toTell, type DriveReport, type DriveState } from "../lib/driveStatus";
import type { SyncStatus } from "../lib/store";
import { formatDuration } from "../lib/timeline";
import { formatDateTime } from "../lib/utils";
import { t } from "../lib/i18n";
import { Modal } from "./ui";

/** Drive asked to start: looked at more often for a while. */
const STARTING_MS = 60_000;

const NOT_WATCHED: DriveReport = { folder: false, running: null, installed: false };

/** Asks the computer about Google Drive, twice a minute. */
function useDrive(dataDir: string, onStopped: () => void) {
  const memory = useRef(NO_MEMORY);
  const report = useRef<DriveReport | null>(null);
  const [view, setView] = useState<{ state: DriveState; installed: boolean; now: number }>({ state: { kind: "unknown" }, installed: false, now: 0 });
  const [startingUntil, setStartingUntil] = useState(0);
  const tell = useRef(onStopped);
  tell.current = onStopped;

  const refresh = useCallback(async () => {
    try {
      report.current = backend.driveStatus ? remembered(await backend.driveStatus(), dataDir, localStorage) : NOT_WATCHED;
      memory.current = look(memory.current, report.current, Date.now());
    } catch (e) {
      console.warn("drive", e);
      report.current = null;
    }
    const now = Date.now();
    const state = driveState(memory.current, report.current, navigator.onLine, now);
    if (state.kind !== "quiet" && state.kind !== "stopped") setStartingUntil(0);
    setView({ state, installed: !!report.current?.installed, now });
    if (toTell(state, localStorage)) tell.current();
  }, [dataDir]);

  const starting = startingUntil > view.now;
  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => void refresh(), starting ? 2_000 : DRIVE_LOOK_MS);
    window.addEventListener("online", refresh);
    window.addEventListener("offline", refresh);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", refresh);
    };
  }, [refresh, starting]);

  const start = async () => {
    setStartingUntil(Date.now() + STARTING_MS);
    try {
      await backend.startDrive?.();
    } catch (e) {
      setStartingUntil(0);
      throw e;
    }
  };
  return { ...view, starting, start };
}

const LIGHT: Record<DriveState["kind"], string> = { unknown: "off", local: "off", active: "ok", offline: "warn", quiet: "warn", stopped: "bad" };

/**
 * The light under the app's name (TOD-300): whether Google Drive runs to carry the changes.
 * It says it in words too, and opens what it means and how to start Drive again.
 */
export function DriveLight({ dataDir, status, presence, host, onStopped }: { dataDir: string; status: SyncStatus; presence: Presence[]; host: string; onStopped: () => void }) {
  const { state, installed, now, starting, start } = useDrive(dataDir, onStopped);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const since = "since" in state ? formatDuration(now - state.since) : "";
  const down = state.kind === "quiet" || state.kind === "stopped";
  const text = starting ? t("drive.starting") : state.kind === "local" && backend.kind === "http" ? t("drive.served") : t(`drive.${state.kind}`, { d: since });
  // Loading and saving say so here, unless Drive has something more serious to say.
  const busy = !down && state.kind !== "offline" && (status === "loading" || status === "saving");
  const others = lastSeen(presence, host);

  const restart = () => {
    setFailed(null);
    start().catch((e) => setFailed(e instanceof Error ? e.message : String(e)));
  };

  return (
    <>
      <button className={`sync drive-light light-${busy ? "busy" : LIGHT[state.kind]}`} onClick={() => setOpen(true)} title={t("drive.open")}>
        <span className="dot" /> <span className="drive-light-text">{busy ? t(`status.${status}`) : text}</span>
      </button>
      {/* Read out when Drive stops or comes back, not at every save. */}
      <span className="sr-only" role="status">
        {state.kind === "stopped" ? t("drive.stoppedTitle") : ""}
      </span>
      {open && (
        <Modal onClose={() => setOpen(false)} className="drive-modal">
          <h3>{t("drive.title")}</h3>
          <p className={`sync light-${LIGHT[state.kind]}`}>
            <span className="dot" /> <strong>{text}</strong>
          </p>
          <p>{t(backend.kind === "http" && state.kind === "local" ? "drive.why.served" : `drive.why.${state.kind}`)}</p>
          {down && installed && (
            <button className="btn-primary" onClick={restart} disabled={starting}>
              {starting ? t("drive.starting") : t("drive.start")}
            </button>
          )}
          {down && !installed && <p className="muted">{t("drive.notFound")}</p>}
          {failed && <p className="check-failed">{failed}</p>}
          {state.kind === "active" && <p className="muted">{t("drive.limits")}</p>}
          {others.length > 0 && (
            <>
              <h4>{t("drive.others")}</h4>
              <ul className="drive-others">
                {others.map((o) => (
                  <li key={o.host} title={formatDateTime(o.at)}>
                    {t("drive.seen", { host: o.host, d: formatDuration(Math.max(0, now - Date.parse(o.at))) })}
                  </li>
                ))}
              </ul>
              <p className="muted">{t("drive.othersHint")}</p>
            </>
          )}
          <div className="modal-actions">
            <button className="btn-ghost" onClick={() => setOpen(false)}>
              {t("common.close")}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
