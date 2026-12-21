import { useEffect, useState, type RefObject } from "react";
import { backend } from "../lib/backend";
import { switchFolder, type Waiting } from "../lib/folderSwitch";
import { t, tn } from "../lib/i18n";

interface Props {
  current: string | null;
  /** The changes the folder in use still has to write. */
  waiting: RefObject<Waiting | null>;
  onDone: (dir: string) => void;
  onCancel?: () => void;
}

export function Setup({ current, waiting, onDone, onCancel }: Props) {
  const [path, setPath] = useState(current ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Changes the switch would lose: said, and asked about, before it is done. */
  const [left, setLeft] = useState(0);

  useEffect(() => {
    if (!current) backend.suggestDataDir().then((s) => s && setPath((p) => p || s));
  }, [current]);

  const browse = async () => {
    const picked = await backend.pickFolder();
    if (picked) setPath(picked);
  };

  const submit = async (lose = false) => {
    const p = path.trim();
    if (!p) return;
    setBusy(true);
    setError(null);
    try {
      // The same folder again loses nothing: its changes go on waiting.
      const held = await switchFolder(p === current ? null : waiting.current, lose, () => backend.setDataDir(p));
      setLeft(held);
      if (!held) onDone(p);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="setup">
      <div className="setup-box">
        <div className="setup-skull">💀</div>
        <h1>TODOOM</h1>
        <p className="tagline">{t("setup.tagline")}</p>

        <label className="setup-label">{t("setup.label")}</label>
        <div className="setup-row">
          {/* Chosen with the dialog only: the app accepts the folder picked there, the Drive folder it proposes, or the current one. */}
          <input aria-label={t("setup.label")} value={path} readOnly onClick={browse} placeholder={t("setup.placeholder")} onKeyDown={(e) => e.key === "Enter" && submit()} title={t("setup.browse")} />
          <button className="btn-ghost" onClick={browse}>
            {t("setup.browse")}
          </button>
        </div>
        <p className="hint">
          {t("setup.hint")} <code>{t("setup.macPath")}</code>.
        </p>
        {error && <div className="error-box">{error}</div>}
        {left > 0 && (
          <div className="error-box" role="alert">
            {tn("setup.unsaved", left)}{" "}
            <button className="link" disabled={busy} onClick={() => submit(true)}>
              {t("setup.lose")}
            </button>
          </div>
        )}
        <div className="setup-actions">
          {onCancel && (
            <button className="btn-ghost" onClick={onCancel}>
              {t("common.cancel")}
            </button>
          )}
          <button className="btn-primary big" disabled={busy || !path.trim()} onClick={() => submit()}>
            {busy ? "…" : t("setup.go")}
          </button>
        </div>
      </div>
    </div>
  );
}
