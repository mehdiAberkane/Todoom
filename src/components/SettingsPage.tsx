import { MAX_IMAGE_SIDE, mayShowImage } from "../lib/imageSize";
import { reviewNotifySettings } from "../lib/reviewWatch";
import { RepoAccess } from "./RepoAccess";
import { Markdown } from "./Markdown";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AppSettings, Board } from "../types";
import { cardsNotify, notifySettings, plain } from "../lib/notify";
import { isTauri } from "../lib/backend";
import { ensurePermission, notifyPermission, show } from "../lib/notifier";
import { imageToBackground } from "../lib/image";
import { t, tn } from "../lib/i18n";
import { boardSetup, defaultTemplate } from "../lib/templates";
import { CardTemplatesSection } from "./CardTemplatesSection";
import { PALETTES, resolvePalette, THEMES, veilOf, type ThemeChoice } from "../lib/appearance";
import { previewAppearance } from "../lib/theme";
import { SnapshotsSection } from "./SnapshotsSection";
import { LocalTrashSection } from "./LocalTrashSection";
import type { InboxIssue } from "../lib/inboxWatcher";
import type { CheckState, UpdateState } from "../lib/updater";
import type { SettingsLayers } from "../lib/settingsLayers";
import { LOCAL_KEYS } from "../lib/localSettings";
import { DangerButton } from "./ui";
import { staleLimits } from "../lib/activityFeed";
import { issueText } from "../lib/doctor";
import { backend } from "../lib/backend";

interface Props {
  settings: AppSettings;
  onSave: (settings: AppSettings) => void;
  /** The settings held by this computer, over the shared ones (TOD-121). */
  layers: Pick<SettingsLayers, "local" | "problem" | "error" | "reset" | "resetAll" | "makeShared">;
  /** Boards in use, for the names of their columns. */
  boards: Board[];
  /** After a snapshot is restored: read the folder again. */
  onRestored: () => void;
  /** A snapshot was made, restored or removed here: the backups' state is read again (TOD-259). */
  onSnapshots: () => void;
  /** The « Folder health » section (TOD-162). */
  health: ReactNode;
  /** The board the quick capture adds to now. */
  captureBoardId: string | null;
  /** Inbox files that couldn't become cards. */
  inboxIssues: InboxIssue[];
  dataDir: string;
  onChangeDataDir: () => void;
  version: string | null;
  update: UpdateState;
  checkState: CheckState;
  onCheckUpdate: () => void;
  onInstallUpdate: () => void;
  onBack: () => void;
}

const SAVE_DELAY_MS = 300;

export function SettingsPage({
  settings,
  onSave,
  layers,
  boards,
  onRestored,
  onSnapshots,
  health,
  captureBoardId,
  inboxIssues,
  dataDir,
  onChangeDataDir,
  version,
  update,
  checkState,
  onCheckUpdate,
  onInstallUpdate,
  onBack,
}: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dim, setDim] = useState(settings.backgroundDim);
  // A palette with a single mode (Néon: dark) ignores the light or dark choice.
  const oneMode = resolvePalette(settings.palette).modes.length < 2;

  // The slider fires on every pixel; write the file once it settles.
  useEffect(() => {
    if (dim === settings.backgroundDim) return;
    const timer = setTimeout(() => onSave({ ...settings, backgroundDim: dim }), SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [dim]); // eslint-disable-line react-hooks/exhaustive-deps

  // A shared picture declaring a huge size isn't decoded here either (TOD-245).
  const background = useMemo(() => (settings.background && mayShowImage(settings.background) ? settings.background : null), [settings.background]);

  // Notifications: the columns of every board, by name, once. A watched name no
  // board uses (« Failed » in French) stays watched but isn't shown.
  const notify = notifySettings(settings);
  const columnNames = (() => {
    const seen = new Map<string, string>();
    for (const b of boards) for (const c of b.columns) if (!seen.has(plain(c.name))) seen.set(plain(c.name), c.name);
    return [...seen.values()];
  })();
  const watched = (name: string) => notify.columns.some((c) => plain(c) === plain(name));
  const saveNotify = (change: Partial<typeof notify>) =>
    onSave({ ...settings, backgroundDim: dim, notifications: { ...notify, ...change } });
  // Served in a browser (todoom serve): the folder is the server's, and there is no PR/MR popup.
  const served = backend.kind === "http";
  const prNotify = reviewNotifySettings(settings);
  const savePrNotify = (change: Partial<typeof prNotify>) =>
    onSave({ ...settings, backgroundDim: dim, reviewNotifications: { ...prNotify, ...change } });
  const cardsOn = cardsNotify(settings);
  const reviewsOn = notify.enabled && prNotify.enabled;
  const [denied, setDenied] = useState(false);
  useEffect(() => {
    notifyPermission().then((p) => setDenied(p === "denied")).catch(() => {});
  }, []);
  const test = async () => {
    const ok = await ensurePermission().catch(() => false);
    setDenied(!ok);
    if (ok) await show([{ tone: "info", title: "Todoom", body: t("notify.test") }]);
  };
  const template = defaultTemplate(settings.boardTemplate, boards);

  // The settings this computer holds for itself, in the page's order.
  const held = LOCAL_KEYS.filter((k) => layers.local[k] !== undefined);
  /** « ce PC », and the way back to the shared value, next to a setting this computer holds. */
  const mark = (...keys: string[]): ReactNode => {
    const mine = keys.filter((k) => held.includes(k));
    if (!mine.length) return null;
    return (
      <span className="local-mark" title={t("local.markTitle")}>
        {t("local.mark")}
        <button className="link" onClick={() => mine.forEach(layers.reset)}>
          {t("local.reset")}
        </button>
      </span>
    );
  };

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      onSave({ ...settings, backgroundDim: dim, background: await imageToBackground(file) });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  return (
    <div className="settings-page">
      <header className="settings-head">
        <button className="btn-ghost" onClick={onBack}>
          {t("settings.back")}
        </button>
        <h1>{t("sidebar.settings")}</h1>
      </header>

      <section className="settings-section local-settings">
        <h2>{t("local.title")}</h2>
        <p className="muted">{t("local.intro")}</p>
        {layers.problem && <div className="check-failed">{t("local.unreadable", { reason: issueText(layers.problem) })}</div>}
        {layers.error && <div className="check-failed">{layers.error}</div>}
        {held.length > 0 ? (
          <div className="settings-row">
            <span className="muted">{t("local.held")}</span>
            {held.map((k) => (
              <span key={k} className="local-chip">
                {t(`local.key.${k}` as "local.key.theme")}
                <button className="link" title={t("local.reset")} aria-label={t("local.reset")} onClick={() => layers.reset(k)}>
                  ↺
                </button>
              </span>
            ))}
          </div>
        ) : (
          !layers.problem && <p className="hint">{t("local.none")}</p>
        )}
        {(held.length > 0 || layers.problem) && (
          <div className="settings-row">
            <DangerButton className="btn-ghost" onConfirm={layers.resetAll} confirmLabel={t("local.resetAllQ")}>
              {t("local.resetAll")}
            </DangerButton>
            {held.length > 0 && (
              <DangerButton className="btn-ghost" onConfirm={layers.makeShared} confirmLabel={t("local.makeSharedQ")}>
                {t("local.makeShared")}
              </DangerButton>
            )}
          </div>
        )}
        {held.length > 0 && <p className="hint">{t("local.makeSharedHint")}</p>}
      </section>

      <section className="settings-section">
        <h2>
          {t("settings.language")} {mark("language")}
        </h2>
        <select aria-label={t("settings.language")}
          className="settings-select"
          value={settings.language ?? "auto"}
          onChange={(e) => onSave({ ...settings, backgroundDim: dim, language: e.target.value === "auto" ? null : (e.target.value as "fr" | "en") })}
        >
          <option value="auto">{t("settings.languageAuto")}</option>
          <option value="fr">Français</option>
          <option value="en">English</option>
        </select>
      </section>

      <section className="settings-section">
        <h2>{t("settings.appearance")}</h2>
        <div className="settings-row">
          <span className="muted">{t("settings.palette")}</span>
          {mark("palette")}
        </div>
        <div className="palette-grid" role="radiogroup" aria-label={t("settings.palette")} onMouseLeave={() => previewAppearance(null)}>
          {PALETTES.map((p) => {
            const current = resolvePalette(settings.palette).id === p.id;
            // The vignette in the mode shown now, when the palette has it.
            const shown = document.documentElement.dataset.theme === "light" ? "light" : "dark";
            const mode = p.modes.includes(shown) ? shown : p.modes[0];
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={current}
                className={`palette-tile${current ? " on" : ""}`}
                onMouseEnter={() => previewAppearance({ palette: p.id, mode })}
                onFocus={() => previewAppearance({ palette: p.id, mode })}
                onBlur={() => previewAppearance(null)}
                onClick={() => onSave({ ...settings, backgroundDim: dim, palette: p.id })}
              >
                <span className="palette-sample" data-palette={p.id} data-theme={mode} aria-hidden="true">
                  {[3, 2, 1].map((cards, i) => (
                    <span key={i} className="palette-col">
                      {Array.from({ length: cards }, (_, j) => (
                        <span key={j} className={`palette-card${i === 0 && j === 0 ? " accent" : ""}`} />
                      ))}
                    </span>
                  ))}
                </span>
                <span className="palette-name">{t(`palette.${p.id}` as "palette.base")}</span>
              </button>
            );
          })}
        </div>
        <div className="settings-row">
          <span className="muted">{t("settings.theme")}</span>
          <select aria-label={t("settings.theme")}
            className="settings-select"
            value={settings.theme ?? "dark"}
            disabled={oneMode}
            title={oneMode ? t("settings.themeOneMode") : undefined}
            onChange={(e) => onSave({ ...settings, backgroundDim: dim, theme: e.target.value as ThemeChoice })}
          >
            {THEMES.map((th) => (
              <option key={th} value={th}>
                {t(`settings.theme.${th}`)}
              </option>
            ))}
          </select>
          {mark("theme")}
          {oneMode && <span className="muted">{t("settings.themeOneMode")}</span>}
        </div>
        <label className="settings-check">
          <input type="checkbox" checked={!!settings.compact} onChange={(e) => onSave({ ...settings, backgroundDim: dim, compact: e.target.checked })} />
          {t("settings.compact")}
          {mark("compact")}
        </label>
        <p className="hint">{t("settings.appearanceHint")}</p>
      </section>

      <section className="settings-section">
        <h2>
          {t("settings.boardTemplate")} {mark("boardTemplate")}
        </h2>
        <select aria-label={t("settings.boardTemplate")}
          className="settings-select"
          value={template}
          onChange={(e) => onSave({ ...settings, backgroundDim: dim, boardTemplate: e.target.value })}
        >
          <option value="simple">{t("tpl.simple")}</option>
          <option value="dev">{t("tpl.dev")}</option>
          {boards.map((b) => (
            <option key={b.id} value={`copy:${b.id}`}>
              {t("tpl.copy", { name: b.name })}
            </option>
          ))}
        </select>
        <p className="hint">{t("settings.boardTemplateColumns", { columns: boardSetup(template, boards).columns.map((c) => c.name).join(" · ") })}</p>
        <p className="hint">{t("settings.boardTemplateHint")}</p>
      </section>

      <CardTemplatesSection templates={settings.cardTemplates ?? []} boards={boards} onSave={(cardTemplates) => onSave({ ...settings, backgroundDim: dim, cardTemplates })} />

      <section className="settings-section">
        <h2>{t("settings.notifications")}</h2>
        <div className="settings-switch">
          <button className="switch" role="switch" aria-checked={notify.enabled} aria-label={t("settings.notifyAll")} onClick={() => saveNotify({ enabled: !notify.enabled })} />
          <strong>{t("settings.notifyAll")}</strong>
          <span className={notify.enabled ? "switch-on" : "muted"}>{t(notify.enabled ? "settings.notifyOn" : "settings.notifyOff")}</span>
          {mark("notifications")}
          <button className="btn-ghost small" onClick={test} disabled={!notify.enabled}>
            {t("settings.notifyTest")}
          </button>
        </div>
        {denied && <div className="check-failed">{t("settings.notifyDenied")}</div>}
        <p className="muted">{t("settings.notifyShared")}</p>
        <h3 className="settings-sub">{t("settings.notifyCards")}</h3>
        <label className="settings-check">
          <input type="checkbox" checked={notify.cards} disabled={!notify.enabled} onChange={(e) => saveNotify({ cards: e.target.checked })} />
          {t("settings.notifyCardsEnabled")}
        </label>
        {isTauri && <p className="hint">{t("settings.notifyHint")}</p>}
        <div className={`notify-options ${cardsOn ? "" : "off"}`}>
          <div className="settings-row">
            <span className="muted">{t("settings.notifyColumns")}</span>
            {columnNames.map((name) => (
              <button
                key={name}
                aria-pressed={watched(name)}
                className={`filter-chip ${watched(name) ? "on" : ""}`}
                disabled={!cardsOn}
                onClick={() =>
                  saveNotify({ columns: watched(name) ? notify.columns.filter((c) => plain(c) !== plain(name)) : [...notify.columns, name] })
                }
              >
                {name}
              </button>
            ))}
          </div>
          <p className="hint">{t("settings.notifyColumnsHint")}</p>
          <label className="settings-check">
            <input type="checkbox" checked={notify.due} disabled={!cardsOn} onChange={(e) => saveNotify({ due: e.target.checked })} />
            {t("settings.notifyDue")}
          </label>
        </div>

        {!served && (
          <>
        <h3 className="settings-sub">{t("settings.prNotify")}</h3>
        <p className="hint">{t("settings.prNotifyHint")}</p>
        <label className="settings-check">
          <input type="checkbox" checked={prNotify.enabled} disabled={!notify.enabled} onChange={(e) => savePrNotify({ enabled: e.target.checked })} />
          {t("settings.prNotifyEnabled")}
          {mark("reviewNotifications")}
        </label>
        <div className={`notify-options ${reviewsOn ? "" : "off"}`}>
          {(["opened", "ciFailed", "merged", "releaseStarted", "releaseFinished", "pluginTopics"] as const).map((kind) => (
            <label key={kind} className="settings-check">
              <input type="checkbox" checked={prNotify[kind]} disabled={!reviewsOn} onChange={(e) => savePrNotify({ [kind]: e.target.checked })} />
              {t(`settings.prNotify.${kind}`)}
            </label>
          ))}
        </div>
        <RepoAccess boards={boards} />
          </>
        )}
      </section>

      <section className="settings-section">
        <h2>
          {t("settings.background")} {mark("background", "backgroundDim")}
        </h2>
        <p className="muted">{t("settings.backgroundShared")}</p>

        <div className="bg-editor">
          <div
            className="bg-preview"
            style={
              background
                ? { backgroundImage: `${veilOf(dim)}, url("${background}")` }
                : undefined
            }
          >
            {!background && <span className="muted">{t(settings.background ? "error.hugeImage" : "settings.backgroundDefault", { max: MAX_IMAGE_SIDE })}</span>}
            <div className="bg-preview-card">{t("settings.cardPreview")}</div>
          </div>

          <div className="bg-controls">
            <input ref={fileInput} type="file" accept="image/*" hidden onChange={(e) => pick(e.target.files?.[0])} />
            <button className="btn-primary" disabled={busy} onClick={() => fileInput.current?.click()}>
              {busy ? t("settings.preparing") : settings.background ? t("settings.changeImage") : t("settings.chooseImage")}
            </button>
            {settings.background && (
              <button className="btn-ghost" onClick={() => onSave({ ...settings, backgroundDim: dim, background: null })}>
                {t("settings.removeImage")}
              </button>
            )}

            <label className="dim-label" htmlFor="bg-dim">
              {t("settings.dim")} <span className="muted">{Math.round(dim * 100)} %</span>
            </label>
            <input
              id="bg-dim"
              type="range"
              min={0}
              max={0.9}
              step={0.05}
              value={dim}
              disabled={!settings.background}
              onChange={(e) => setDim(Number(e.target.value))}
            />
            <p className="hint">{t("settings.dimHint")}</p>
            {error && <div className="error-box">{error}</div>}
          </div>
        </div>
      </section>

      <section className="settings-section">
        <h2>{t("capture.title")}</h2>
        <p className="muted">{t(served ? "capture.servedIntro" : "capture.intro")}</p>
        <div className="settings-row">
          <span className="muted">{t("capture.board")}</span>
          {mark("captureBoard")}
          <select aria-label={t("capture.board")}
            className="settings-select"
            value={captureBoardId ?? ""}
            onChange={(e) => onSave({ ...settings, backgroundDim: dim, captureBoard: e.target.value })}
          >
            {boards.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </div>
      </section>

      <section className="settings-section">
        <h2>{t("reading.title")}</h2>
        <p className="muted">{t("reading.intro")}</p>
        <p className="hint">{t("local.allComputers")}</p>
        <label className="settings-check">
          <input
            type="checkbox"
            checked={settings.readingCopy !== false}
            onChange={(e) => onSave({ ...settings, backgroundDim: dim, readingCopy: e.target.checked })}
          />
          {t("reading.enabled")}
        </label>
        <label className="settings-check">
          <input
            type="checkbox"
            checked={settings.weeklySummary !== false}
            disabled={settings.readingCopy === false}
            onChange={(e) => onSave({ ...settings, backgroundDim: dim, weeklySummary: e.target.checked })}
          />
          {t("weekly.enabled")}
        </label>
        <p className="muted">{t("inbox.intro", { board: boards.find((b) => b.id === captureBoardId)?.name ?? "—" })}</p>
        <label className="settings-check">
          <input type="checkbox" checked={settings.inbox !== false} onChange={(e) => onSave({ ...settings, backgroundDim: dim, inbox: e.target.checked })} />
          {t("inbox.enabled")}
        </label>
        {inboxIssues.length > 0 && (
          <div className="check-failed">
            {t("inbox.issues")}
            <ul>
              {inboxIssues.map((i) => (
                <li key={i.name}>
                  {i.name} : {t(`inbox.problem.${i.problem}`)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section className="settings-section">
        <h2>{t("settings.claims")}</h2>
        <p className="muted">{t("settings.claimsIntro")}</p>
        {(["claimHours", "claimTodoHours"] as const).map((key) => (
          <label key={key} className="settings-row">
            {mark(key)}
            <span>{t(`settings.${key}`)}</span>
            <select value={staleLimits(settings)[key === "claimHours" ? "hours" : "todoHours"]} onChange={(e) => onSave({ ...settings, backgroundDim: dim, [key]: Number(e.target.value) })}>
              {[...new Set([1, 2, 4, 8, 12, 24, 48, 72, 168, staleLimits(settings)[key === "claimHours" ? "hours" : "todoHours"]])]
                .sort((a, b) => a - b)
                .map((h) => (
                  <option key={h} value={h}>
                    {tn("settings.hours", h)}
                  </option>
                ))}
            </select>
          </label>
        ))}
      </section>

      {health}

      <SnapshotsSection
        keep={settings.snapshotKeep}
        onKeep={(n) => onSave({ ...settings, backgroundDim: dim, snapshotKeep: n })}
        keepMark={mark("snapshotKeep")}
        onRestored={onRestored}
        onChanged={onSnapshots}
      />

      <LocalTrashSection onRestored={onRestored} />

      <section className="settings-section">
        <h2>{t("settings.dataDir")}</h2>
        <div className="settings-row">
          <code className="settings-path">{dataDir}</code>
          {!served && (
            <button className="btn-ghost" onClick={onChangeDataDir}>
              {t("settings.change")}
            </button>
          )}
        </div>
        {served && <p className="hint">{t("settings.dataDirServed")}</p>}
      </section>

      {version && (
        <section className="settings-section">
          <h2>{t("settings.about")}</h2>
          <p className="muted">Todoom v{version}</p>
          <div className="settings-row">
            {update.kind === "available" ? (
              <button className="btn-primary" onClick={onInstallUpdate}>
                {t("update.available", { version: update.version })}
              </button>
            ) : (
              <button
                className="btn-ghost"
                onClick={onCheckUpdate}
                disabled={checkState.kind === "checking" || update.kind === "installing"}
              >
                {checkState.kind === "checking" ? t("settings.checking") : t("settings.checkNow")}
              </button>
            )}
            {update.kind === "installing" && (
              <span className="muted">
                {update.newer && `${t("update.newer", { version: update.newer.version })} `}
                {t("update.installing")}
              </span>
            )}
            {update.kind === "gone" && checkState.kind === "idle" && <span className="muted">{t("update.gone", { version: update.version })}</span>}
            {update.kind !== "installing" && checkState.kind === "upToDate" && update.kind !== "available" && (
              <span className="check-ok">{t("settings.upToDate")}</span>
            )}
            {checkState.kind === "failed" && (
              <span className="check-failed" title={checkState.message}>
                {t("settings.checkFailed")}
              </span>
            )}
          </div>
          {update.kind === "available" && update.notes && (
            <div className="update-notes">
              <Markdown text={update.notes} />
            </div>
          )}
          <p className="hint">{t("settings.checkHint")}</p>
        </section>
      )}
    </div>
  );
}
