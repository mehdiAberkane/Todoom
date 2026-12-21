import { openExternal } from "../lib/open";
import { useState } from "react";
import type { Author, Board } from "../types";
import { INFO_SECTIONS, type BoardInfo, type CheckState, type InfoSection } from "../lib/boardInfo";
import { agentPrompt, draftOf, fieldsOf, isFilled, SHEET_FIELDS, STATE_ICON, tk, type Col, type Draft, type FieldSpec, type ProjectLife } from "../lib/sheetFields";
import { locale, t, tn } from "../lib/i18n";
import { LIMITS } from "../lib/validate";
import { Markdown } from "./Markdown";

const when = (iso: string) => new Date(iso).toLocaleString(locale(), { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
const who = (by: Author | undefined) => (by ? [by.agent, by.host].filter(Boolean).join(" · ") : "");
const isUrl = (s: string) => /^https?:\/\//i.test(s);

/**
 * The board's project sheet (TOD-129): what there is to know about its
 * application, section by section, mostly filled by an agent (todoom info,
 * update_board_info) and changed here by hand. Shown in place of the columns.
 */
export function ProjectSheet({
  board,
  boards,
  info,
  life,
  onSave,
  onOpenContext,
  onShowReviews,
}: {
  board: Board;
  boards: Board[];
  info: BoardInfo | undefined;
  life: ProjectLife;
  onSave: (section: InfoSection, fields: Record<string, unknown>) => boolean;
  onOpenContext: () => void;
  onShowReviews: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const filled = INFO_SECTIONS.filter((s) => isFilled(info?.sections[s] as Record<string, unknown> | undefined));
  const prompt = agentPrompt(board);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // No clipboard here: the sentence stays shown to be copied by hand.
    }
  };
  const boardName = (id: string) => boards.find((b) => b.id === id)?.name ?? t("sheet.unknownBoard");
  const section = (s: InfoSection) => (
    <SheetSection key={s} section={s} values={info?.sections[s] as Record<string, unknown> | undefined} board={board} boards={boards} boardName={boardName} onSave={(fields) => onSave(s, fields)} />
  );

  return (
    <div className="sheet">
      <div className="sheet-head">
        <h2>{t("sheet.title")}</h2>
        <span className="muted">{t("sheet.filled", { n: filled.length, total: INFO_SECTIONS.length })}</span>
        <button className="btn-ghost small" onClick={copy} title={prompt}>
          {copied ? t("sheet.copied") : t("sheet.copyPrompt")}
        </button>
      </div>
      {filled.length === 0 && (
        <div className="sheet-empty">
          <p>{t("sheet.emptyIntro")}</p>
          <code className="sheet-prompt">{prompt}</code>
        </div>
      )}
      <div className="sheet-grid">
        {section("identity")}
        <section className="sheet-section">
          <header className="sheet-section-head">
            <h3>{t("sheet.section.context")}</h3>
            <button className="btn-ghost small" onClick={onOpenContext}>
              {t("sheet.openContext")}
            </button>
          </header>
          {board.description?.trim() ? (
            <div className="sheet-context">
              <Markdown text={board.description} />
            </div>
          ) : (
            <p className="muted">{t("board.contextEmpty")}</p>
          )}
          {board.repo && (
            <p className="sheet-meta">
              {t("sheet.repo")} : {board.repo}
            </p>
          )}
        </section>
        {section("tech")}
        {section("ci")}
        {section("security")}
        {section("quality")}
        {section("releases")}
        <section className="sheet-section">
          <header className="sheet-section-head">
            <h3>{t("sheet.section.life")}</h3>
            {board.repo && (
              <button className="btn-ghost small" onClick={onShowReviews}>
                {t("sheet.openReviews")}
              </button>
            )}
          </header>
          <ul className="sheet-facts">
            <li>
              <strong>{t("sheet.life.open")}</strong> {tn("board.cards", life.open)}
              {life.columns.length > 0 && <span className="muted"> ({life.columns.map((c) => `${c.name} ${c.count}`).join(" · ")})</span>}
            </li>
            <li>
              <strong>{t("sheet.life.done")}</strong> {t("sheet.life.doneValue", { n: life.doneThisWeek })}
              {life.perWeek !== null && <span className="muted"> · {t("sheet.life.perWeek", { n: life.perWeek.toLocaleString(locale()) })}</span>}
            </li>
            <li>
              <strong>{t("sheet.life.claimed")}</strong> {life.claimed}
            </li>
            <li>
              <strong>{t("sheet.life.last")}</strong> {life.lastActivity ? when(life.lastActivity) : "—"}
            </li>
          </ul>
          <p className="sheet-meta">{t("sheet.life.computed")}</p>
        </section>
        {section("watch")}
        {section("decisions")}
        {section("related")}
      </div>
    </div>
  );
}

/** One section: what it holds, or what it waits for; « Modifier » turns it into a form. */
function SheetSection({
  section,
  values,
  board,
  boards,
  boardName,
  onSave,
}: {
  section: InfoSection;
  values: Record<string, unknown> | undefined;
  board: Board;
  boards: Board[];
  boardName: (id: string) => string;
  /** Whether it was written: not when a text is longer than the sheet allows. */
  onSave: (fields: Record<string, unknown>) => boolean;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [refused, setRefused] = useState(false);
  const filled = isFilled(values);
  const save = () => {
    const ok = !draft || onSave(fieldsOf(section, draft));
    setRefused(!ok);
    if (ok) setDraft(null);
  };
  return (
    <section className={`sheet-section ${draft ? "editing" : ""}`}>
      <header className="sheet-section-head">
        <h3>{tk(`sheet.section.${section}`)}</h3>
        {!draft && (
          <button className="btn-ghost small" onClick={() => setDraft(draftOf(section, values))}>
            {t("sheet.edit")}
          </button>
        )}
      </header>
      {draft ? (
        <SectionForm section={section} draft={draft} setDraft={setDraft} board={board} boards={boards} onSave={save} onCancel={() => (setRefused(false), setDraft(null))} />
      ) : filled ? (
        <SectionView section={section} values={values!} boardName={boardName} />
      ) : (
        <p className="muted">{tk(`sheet.hint.${section}`)}</p>
      )}
      {refused && <div className="error-box">{t("sheet.refused", { text: LIMITS.text, line: LIMITS.itemText })}</div>}
      {!draft && typeof values?.filledAt === "string" && (
        <p className="sheet-meta">{t("sheet.filledBy", { date: when(values.filledAt), who: who(values.filledBy as Author | undefined) || "—" })}</p>
      )}
    </section>
  );
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** A cell of a row: a link when it is a web address, the board's name for a board. */
function Cell({ value, col, boardName }: { value: string; col: Col; boardName: (id: string) => string }) {
  if (col.board) return <>{boardName(value)}</>;
  if (isUrl(value))
    return (
      <a
        href={value}
        rel="noreferrer noopener"
        onClick={(e) => {
          e.preventDefault();
          openExternal(value);
        }}
      >
        {value}
      </a>
    );
  return col.key === "where" || col.key === "command" ? <code>{value}</code> : <>{value}</>;
}

function RowView({ row, spec, boardName }: { row: Record<string, unknown>; spec: { cols: readonly Col[] }; boardName: (id: string) => string }) {
  const cells = spec.cols.filter((c) => str(row[c.key]));
  return (
    <>
      {cells.map((c, i) => (
        <span key={c.key}>
          {i > 0 && " — "}
          <Cell value={str(row[c.key])} col={c} boardName={boardName} />
        </span>
      ))}
    </>
  );
}

function SectionView({ section, values, boardName }: { section: InfoSection; values: Record<string, unknown>; boardName: (id: string) => string }) {
  return (
    <div className="sheet-view">
      {SHEET_FIELDS[section].map((spec) => {
        const value = values[spec.key];
        if (spec.kind === "checks") return <ChecksView key={spec.key} names={spec.names} checks={(value ?? {}) as Record<string, { state: CheckState; tool?: string; where?: string; note?: string }>} />;
        if (value === undefined || value === null || (Array.isArray(value) && !value.length)) return null;
        const label = <strong>{tk(`sheet.field.${spec.key}`)}</strong>;
        if (spec.kind === "line") return <p key={spec.key}>{label} {isUrl(str(value)) ? <Cell value={str(value)} col={{ key: spec.key }} boardName={boardName} /> : str(value)}</p>;
        if (spec.kind === "enum") return <p key={spec.key}>{label} {tk(`sheet.${spec.key}.${str(value)}`)}</p>;
        if (spec.kind === "bool") return <p key={spec.key}>{label} {value ? `✓ ${t("sheet.yes")}` : `✗ ${t("sheet.no")}`}</p>;
        if (spec.kind === "list")
          return (
            <p key={spec.key}>
              {label} {(value as unknown[]).map(str).join(", ")}
            </p>
          );
        if (spec.kind === "object")
          return (
            <p key={spec.key}>
              {label} <RowView row={value as Record<string, unknown>} spec={spec} boardName={boardName} />
            </p>
          );
        return (
          <div key={spec.key}>
            {label}
            <ul>
              {(value as Record<string, unknown>[]).map((row, i) => (
                <li key={i}>
                  <RowView row={row} spec={spec} boardName={boardName} />
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {str(values.text).trim() && <Markdown text={str(values.text)} />}
    </div>
  );
}

/** The grid of checks: the state as an icon and a word, never as a color alone. */
function ChecksView({ names, checks }: { names: readonly string[]; checks: Record<string, { state: CheckState; tool?: string; where?: string; note?: string }> }) {
  return (
    <table className="sheet-checks">
      <tbody>
        {names.map((name) => {
          const c = checks[name];
          return (
            <tr key={name}>
              <th scope="row">{tk(`sheet.check.${name}`)}</th>
              <td className={`check-state ${c ? `check-${c.state}` : "check-none"}`}>
                {c ? `${STATE_ICON[c.state]} ${tk(`sheet.state.${c.state}`)}` : `— ${t("sheet.state.none")}`}
              </td>
              <td>
                {c?.tool}
                {c?.where && (
                  <>
                    {c.tool && " · "}
                    <code>{c.where}</code>
                  </>
                )}
                {c?.note && <span className="muted"> {c.note}</span>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function SectionForm({
  section,
  draft,
  setDraft,
  board,
  boards,
  onSave,
  onCancel,
}: {
  section: InfoSection;
  draft: Draft;
  setDraft: (d: Draft) => void;
  board: Board;
  boards: Board[];
  onSave: () => void;
  onCancel: () => void;
}) {
  const set = (key: string, value: Draft[string]) => setDraft({ ...draft, [key]: value });
  return (
    <div className="sheet-form">
      {SHEET_FIELDS[section].map((spec) => (
        <Field key={spec.key} spec={spec} value={draft[spec.key]} onChange={(v) => set(spec.key, v)} board={board} boards={boards} />
      ))}
      <label className="sheet-field">
        <span>{t("sheet.field.text")}</span>
        <textarea value={str(draft.text)} onChange={(e) => set("text", e.target.value)} rows={4} placeholder={t("sheet.textPlaceholder")} />
      </label>
      <div className="modal-foot">
        <button className="btn-ghost" onClick={onCancel}>
          {t("common.cancel")}
        </button>
        <button className="btn-primary" onClick={onSave}>
          {t("cardModal.save")}
        </button>
      </div>
    </div>
  );
}

type Checks = Record<string, { state: CheckState | ""; tool: string; where: string; note: string }>;
type Rows = Record<string, string>[];

function Field({ spec, value, onChange, board, boards }: { spec: FieldSpec; value: Draft[string]; onChange: (v: Draft[string]) => void; board: Board; boards: Board[] }) {
  const label = tk(`sheet.field.${spec.key}`);
  if (spec.kind === "line")
    return (
      <label className="sheet-field">
        <span>{label}</span>
        <input value={str(value)} onChange={(e) => onChange(e.target.value)} />
      </label>
    );
  if (spec.kind === "enum" || spec.kind === "bool") {
    const options = spec.kind === "enum" ? spec.options.map((o) => [o, tk(`sheet.${spec.key}.${o}`)]) : [["yes", t("sheet.yes")], ["no", t("sheet.no")]];
    return (
      <label className="sheet-field">
        <span>{label}</span>
        <select value={str(value)} onChange={(e) => onChange(e.target.value)}>
          <option value="">—</option>
          {options.map(([v, text]) => (
            <option key={v} value={v}>
              {text}
            </option>
          ))}
        </select>
      </label>
    );
  }
  if (spec.kind === "list")
    return (
      <label className="sheet-field">
        <span>{label}</span>
        <textarea value={str(value)} onChange={(e) => onChange(e.target.value)} rows={3} placeholder={t("sheet.onePerLine")} />
      </label>
    );
  if (spec.kind === "checks") {
    const checks = value as Checks;
    const setCheck = (name: string, patch: Partial<Checks[string]>) => onChange({ ...checks, [name]: { ...checks[name], ...patch } });
    return (
      <table className="sheet-checks editing">
        <tbody>
          {spec.names.map((name) => (
            <tr key={name}>
              <th scope="row">{tk(`sheet.check.${name}`)}</th>
              <td>
                <select value={checks[name]?.state ?? ""} onChange={(e) => setCheck(name, { state: e.target.value as CheckState | "" })} aria-label={tk(`sheet.check.${name}`)}>
                  <option value="">— {t("sheet.state.none")}</option>
                  {(["yes", "no", "unknown"] as const).map((s) => (
                    <option key={s} value={s}>
                      {STATE_ICON[s]} {tk(`sheet.state.${s}`)}
                    </option>
                  ))}
                </select>
              </td>
              <td>
                <input aria-label={t("sheet.field.tool")} value={checks[name]?.tool ?? ""} placeholder={t("sheet.field.tool")} onChange={(e) => setCheck(name, { tool: e.target.value })} />
              </td>
              <td>
                <input aria-label={t("sheet.field.where")} value={checks[name]?.where ?? ""} placeholder={t("sheet.field.where")} onChange={(e) => setCheck(name, { where: e.target.value })} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  // rows, or a single object (one row, no adding).
  const shown: Rows = (value as Rows).length ? (value as Rows) : spec.kind === "object" ? [{}] : [];
  const setRow = (i: number, key: string, v: string) => onChange(shown.map((r, j) => (j === i ? { ...r, [key]: v } : r)));
  const others = boards.filter((b) => b.id !== board.id && !b.archivedAt);
  return (
    <div className="sheet-field">
      <span>{label}</span>
      {shown.map((row, i) => (
        <div className="sheet-row" key={i}>
          {spec.cols.map((c) =>
            c.board ? (
              <select key={c.key} value={row[c.key] ?? ""} onChange={(e) => setRow(i, c.key, e.target.value)} aria-label={tk(`sheet.field.${c.key}`)}>
                <option value="">—</option>
                {others.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            ) : (
              <input aria-label={tk(`sheet.field.${c.key}`)} key={c.key} value={row[c.key] ?? ""} placeholder={tk(`sheet.field.${c.key}`)} onChange={(e) => setRow(i, c.key, e.target.value)} />
            ),
          )}
          {spec.kind === "rows" && (
            <button className="icon-btn" onClick={() => onChange(shown.filter((_, j) => j !== i))} title={t("sheet.removeRow")}>
              ✕
            </button>
          )}
        </div>
      ))}
      {spec.kind === "rows" && (
        <button className="btn-ghost small" onClick={() => onChange([...shown, {}])}>
          {t("sheet.addRow")}
        </button>
      )}
    </div>
  );
}
