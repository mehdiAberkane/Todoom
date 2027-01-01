import { useState } from "react";
import type { Board } from "../types";
import { t } from "../lib/i18n";
import { CharCount, LimitBanner, Modal } from "./ui";
import { LIMITS } from "../lib/validate";
import { Markdown } from "./Markdown";
import { branchName, DEFAULT_BRANCH_FORMAT } from "../lib/dev";
import { parseRepo, repoKey } from "../lib/reviews";
import { parseSvn, svnKey } from "../lib/svn";
import { parsePlugin, pluginKey } from "../lib/wpPlugin";
import { backend } from "../lib/backend";
import { mergeSetting, type MergeAction } from "../lib/reviewWatch";
import { isClosedColumn } from "../lib/links";

/**
 * The board's context page: repository, working rules, vocabulary, what each
 * column means. Agents read it before taking a ticket. Saved when closed.
 */
export function BoardContext({
  board,
  onSave,
  onClose,
  onOpenSheet,
}: {
  board: Board;
  onSave: (b: Board) => void;
  onClose: () => void;
  /** Goes to the board's whole project sheet (TOD-129), once this page is saved. */
  onOpenSheet?: () => void;
}) {
  const [text, setText] = useState(board.description ?? "");
  const [preview, setPreview] = useState(false);
  const [format, setFormat] = useState(board.branchFormat ?? "");
  const [repo, setRepo] = useState(board.repo ?? "");
  const [plugin, setPlugin] = useState(board.plugin ?? "");
  const [svn, setSvn] = useState(board.svn ?? "");
  // When a card's PR/MR is merged (TOD-69): what to do, and to which column ("" : « A verifier »).
  const [mergeAction, setMergeAction] = useState<MergeAction>(board.onMerge?.action ?? "propose");
  const [mergeColumn, setMergeColumn] = useState(board.onMerge?.columnId ?? "");
  // A card in « A verifier » no longer blocks those depending on it (TOD-102).
  const [reviewUnblocks, setReviewUnblocks] = useState(board.dependencyDoneAt === "review");

  const tooLong = text.trimEnd().length > LIMITS.text;
  const close = () => {
    if (tooLong) return;
    const value = text.trim() ? text.replace(/\s+$/, "") : "";
    // The default format is not written: the board keeps following it if it changes.
    const branchFormat = format.trim() && format.trim() !== DEFAULT_BRANCH_FORMAT ? format.trim() : undefined;
    const repoValue = repo.trim() || undefined;
    // Typed here by the user: this computer may read it, no question to ask (TOD-244).
    const typed = repoValue !== board.repo ? parseRepo(repoValue) : null;
    // Kept by its short name; what isn't one stays as typed, and the panel says so.
    const pluginValue = parsePlugin(plugin) ?? (plugin.trim() || undefined);
    const typedPlugin = pluginValue !== board.plugin ? parsePlugin(pluginValue) : null;
    const svnValue = svn.trim() || undefined;
    const typedSvn = svnValue !== board.svn ? parseSvn(svnValue) : null;
    const typedKeys = [...(typed ? [repoKey(typed)] : []), ...(typedPlugin ? [pluginKey(typedPlugin)] : []), ...(typedSvn ? [svnKey(typedSvn)] : [])];
    if (typedKeys.length) backend.setForgeRepos(typedKeys, true).catch(() => {});
    // The default (offer, to « A verifier ») is not written.
    const onMerge = mergeAction === "propose" && !mergeColumn ? undefined : { action: mergeAction, ...(mergeColumn ? { columnId: mergeColumn } : {}) };
    const mergeChanged = JSON.stringify(onMerge ?? null) !== JSON.stringify(board.onMerge ?? null);
    const dependencyChanged = reviewUnblocks !== (board.dependencyDoneAt === "review");
    if (value !== (board.description ?? "") || branchFormat !== board.branchFormat || repoValue !== board.repo || pluginValue !== board.plugin || svnValue !== board.svn || mergeChanged || dependencyChanged) {
      const { branchFormat: _old, repo: _oldRepo, plugin: _oldPlugin, svn: _oldSvn, onMerge: _oldMerge, dependencyDoneAt: _oldDeps, ...rest } = board;
      onSave({
        ...rest,
        description: value,
        ...(branchFormat ? { branchFormat } : {}),
        ...(repoValue ? { repo: repoValue } : {}),
        ...(pluginValue ? { plugin: pluginValue } : {}),
        ...(svnValue ? { svn: svnValue } : {}),
        ...(onMerge ? { onMerge } : {}),
        ...(reviewUnblocks ? { dependencyDoneAt: "review" as const } : {}),
      });
    }
    onClose();
  };
  // The column named « A verifier » (or alike), where merged ones go unless another is chosen.
  const defaultColumn = mergeSetting({ ...board, onMerge: undefined }).column?.name;
  // An example card of this board, to show what the format gives.
  const example = branchName(
    { id: "example", number: 51, title: t("context.branchExampleTitle"), labels: [] } as unknown as Parameters<typeof branchName>[0],
    board,
    format.trim() || DEFAULT_BRANCH_FORMAT,
  );

  const template = () =>
    setText(
      t("context.template", {
        columns: board.columns.map((c) => `- « ${c.name} » : …`).join("\n"),
      }),
    );

  return (
    <Modal onClose={close} className="context-modal">
      <div className="modal-head">
        <h3>{t("context.title", { name: board.name })}</h3>
        <button className="icon-btn" onClick={close} title={t("common.closeEsc")}>
          ✕
        </button>
      </div>
      {tooLong && <LimitBanner text={t("limit.over", { field: t("limit.context"), max: LIMITS.text })} onDiscard={onClose} />}
      <p className="muted">{t("context.intro")}</p>
      {preview ? (
        <div className="context-preview">
          <Markdown text={text} />
        </div>
      ) : (
        <textarea aria-label={t("context.placeholder")} className="context-text" value={text} onChange={(e) => setText(e.target.value)} placeholder={t("context.placeholder")} autoFocus />
      )}
      <CharCount value={text} max={LIMITS.text} />
      <div className="branch-format">
        <label>
          {t("context.repo")}
          <input
            value={repo}
            maxLength={LIMITS.url}
            placeholder="https://github.com/…/…"
            spellCheck={false}
            className={repo.trim() && !parseRepo(repo) ? "invalid" : ""}
            onChange={(e) => setRepo(e.target.value)}
          />
        </label>
        <p className="hint">{repo.trim() && !parseRepo(repo) ? t("context.repoInvalid") : t("context.repoHint")}</p>
      </div>
      {repo.trim() && (
        <div className="branch-format merge-setting">
          <label>
            {t("context.onMerge")}
            <select value={mergeAction} onChange={(e) => setMergeAction(e.target.value as MergeAction)}>
              {(["none", "propose", "move"] as const).map((a) => (
                <option key={a} value={a}>
                  {t(`context.onMerge.${a}`)}
                </option>
              ))}
            </select>
            {mergeAction !== "none" && (
              <select value={mergeColumn} onChange={(e) => setMergeColumn(e.target.value)} aria-label={t("context.onMergeColumn")}>
                <option value="">{t("context.onMergeDefault", { column: defaultColumn ?? "—" })}</option>
                {board.columns
                  .filter((c) => !isClosedColumn(c))
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            )}
          </label>
          <p className="hint">{mergeAction !== "none" && !mergeColumn && !defaultColumn ? t("context.onMergeNoColumn") : t("context.onMergeHint")}</p>
        </div>
      )}
      <div className="branch-format">
        <label>
          {t("context.plugin")}
          <input
            value={plugin}
            maxLength={LIMITS.url}
            placeholder="https://wordpress.org/plugins/…/"
            spellCheck={false}
            className={plugin.trim() && !parsePlugin(plugin) ? "invalid" : ""}
            onChange={(e) => setPlugin(e.target.value)}
          />
        </label>
        <p className="hint">{plugin.trim() && !parsePlugin(plugin) ? t("context.pluginInvalid") : t("context.pluginHint")}</p>
      </div>
      <div className="branch-format">
        <label>
          {t("context.svn")}
          <input value={svn} maxLength={LIMITS.url} placeholder="https://svn.…/trunk" spellCheck={false} className={svn.trim() && !parseSvn(svn) ? "invalid" : ""} onChange={(e) => setSvn(e.target.value)} />
        </label>
        <p className="hint">{svn.trim() && !parseSvn(svn) ? t("context.svnInvalid") : t("context.svnHint")}</p>
      </div>
      <div className="branch-format dependency-setting">
        <label className="check">
          <input type="checkbox" checked={reviewUnblocks} onChange={(e) => setReviewUnblocks(e.target.checked)} />
          {t("context.reviewUnblocks")}
        </label>
        <p className="hint">{t("context.reviewUnblocksHint")}</p>
      </div>
      <div className="branch-format">
        <label>
          {t("context.branchFormat")}
          <input value={format} maxLength={LIMITS.branch} placeholder={DEFAULT_BRANCH_FORMAT} spellCheck={false} onChange={(e) => setFormat(e.target.value)} />
        </label>
        <p className="hint">{t("context.branchFormatHint", { example })}</p>
      </div>
      <div className="modal-foot">
        {onOpenSheet && (
          <button className="btn-ghost" onClick={() => !tooLong && (close(), onOpenSheet())} title={t("sheet.buttonTitle")}>
            {t("sheet.seeSheet")}
          </button>
        )}
        {text.trim() && (
          <button className="btn-ghost" onClick={() => setPreview((p) => !p)}>
            {preview ? t("md.edit") : t("md.preview")}
          </button>
        )}
        {!text.trim() && (
          <button className="btn-ghost" onClick={template}>
            {t("context.useTemplate")}
          </button>
        )}
        <button className="btn-primary" onClick={close}>
          {t("cardModal.save")}
        </button>
      </div>
    </Modal>
  );
}

/** The first line of the context worth showing under the board's name. */
export function contextSummary(description: string | undefined): string | null {
  const lines = (description ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  // A heading such as "## Dépôt" says little: the first line of text does.
  const line = lines.find((l) => !l.startsWith("#")) ?? lines[0];
  return line ? line.replace(/^#+\s*/, "").replace(/^[-*]\s+/, "") : null;
}
