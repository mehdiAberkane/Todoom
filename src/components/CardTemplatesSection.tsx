import { useState } from "react";
import type { Board, CustomTemplate } from "../types";
import { checkTemplates, putTemplate, sameName } from "../lib/templates";
import { prioritiesOf } from "../lib/priority";
import { LIMITS } from "../lib/validate";
import { t } from "../lib/i18n";
import { DangerButton } from "./ui";

const EMPTY: CustomTemplate = { name: "", description: "", checklist: [], labels: [] };

/** The names used on the boards, each once, case and accents aside. */
const once = (names: string[]) => names.filter((n, i) => names.findIndex((x) => sameName(x, n)) === i);

/** The user's card templates (TOD-192), shared by every board and computer: create, edit, rename, delete. */
export function CardTemplatesSection({ templates, boards, onSave }: { templates: CustomTemplate[]; boards: Board[]; onSave: (templates: CustomTemplate[]) => void }) {
  /** The template being edited: the name it has in the list (null: a new one), and the form. */
  const [edited, setEdited] = useState<{ was: string | null; form: CustomTemplate; items: string } | null>(null);
  const form = edited?.form;
  const set = (patch: Partial<CustomTemplate>) => setEdited((e) => e && { ...e, form: { ...e.form, ...patch } });
  const labels = once([...boards.flatMap((b) => b.labels.map((l) => l.name)), ...(form?.labels ?? [])]);
  const priorities = once([...boards.flatMap((b) => prioritiesOf(b).map((p) => p.name)), ...(form?.priority ? [form.priority] : [])]);

  const next = edited && putTemplate(templates, { ...edited.form, checklist: edited.items.split("\n") }, edited.was);
  const problem = edited && form ? (templates.some((x) => x.name !== edited.was && sameName(x.name, form.name)) ? "taken" : checkTemplates(next!)) : null;
  const open = (template: CustomTemplate | null) =>
    setEdited({ was: template?.name ?? null, form: template ?? EMPTY, items: template?.checklist.join("\n") ?? "" });

  return (
    <section className="settings-section">
      <h2>{t("ctpl.title")}</h2>
      <p className="hint">{t("ctpl.hint")}</p>
      {templates.length > 0 && (
        <ul className="template-list">
          {templates.map((x) => (
            <li key={x.name}>
              <span className="template-name">{x.name}</span>
              <button className="btn-ghost small" onClick={() => open(x)}>
                {t("ctpl.edit")}
              </button>
              <DangerButton
                className="icon-btn"
                title={t("ctpl.delete")}
                confirmLabel={t("common.sureQ")}
                onConfirm={() => {
                  onSave(templates.filter((y) => y !== x));
                  if (edited?.was === x.name) setEdited(null);
                }}
              >
                ✕
              </DangerButton>
            </li>
          ))}
        </ul>
      )}
      {!edited || !form ? (
        <button className="btn-ghost" onClick={() => open(null)}>
          {t("ctpl.new")}
        </button>
      ) : (
        <form
          className="template-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (problem || !next) return;
            onSave(next);
            setEdited(null);
          }}
        >
          <label>
            {t("ctpl.name")}
            <input autoFocus value={form.name} maxLength={LIMITS.name} onChange={(e) => set({ name: e.target.value })} />
          </label>
          <label>
            {t("field.description")}
            <textarea rows={7} value={form.description} maxLength={LIMITS.text} onChange={(e) => set({ description: e.target.value })} />
          </label>
          <label>
            {t("ctpl.checklist")}
            <textarea rows={4} value={edited.items} onChange={(e) => setEdited({ ...edited, items: e.target.value })} />
          </label>
          {labels.length > 0 && (
            <div>
              {t("field.labels")}
              <div className="template-labels">
                {labels.map((name) => {
                  const on = form.labels.some((l) => sameName(l, name));
                  return (
                    <button
                      key={name}
                      type="button"
                      className={`filter-chip ${on ? "on" : ""}`}
                      aria-pressed={on}
                      onClick={() => set({ labels: on ? form.labels.filter((l) => !sameName(l, name)) : [...form.labels, name] })}
                    >
                      {name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <label>
            {t("field.priority")}
            <select value={form.priority ?? ""} onChange={(e) => set({ priority: e.target.value || undefined })}>
              <option value="">{t("ctpl.noPriority")}</option>
              {priorities.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </label>
          {problem && problem !== "name" && <p className="error-box">{t(`ctpl.problem.${problem}`)}</p>}
          <div className="settings-row">
            <button className="btn-primary" disabled={!!problem}>
              {t("ctpl.save")}
            </button>
            <button type="button" className="btn-ghost" onClick={() => setEdited(null)}>
              {t("common.cancel")}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

/** « Save as template » in a card's window: asks for the name, then says it is done. */
export function SaveAsTemplate({ title, templates, onSave }: { title: string; templates: CustomTemplate[]; onSave: (name: string) => ReturnType<typeof checkTemplates> }) {
  const [name, setName] = useState<string | null>(null);
  const [said, setSaid] = useState<{ text: string; error?: boolean } | null>(null);
  const exists = name !== null && templates.some((x) => sameName(x.name, name));
  if (name === null)
    return (
      <>
        <button className="btn-ghost full" title={t("ctpl.fromCardTitle")} onClick={() => (setSaid(null), setName(title.trim().slice(0, LIMITS.name)))}>
          {t("ctpl.fromCard")}
        </button>
        {said && <p className={said.error ? "error-box" : "hint"}>{said.text}</p>}
      </>
    );
  return (
    <form
      className="transfer-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) return;
        const problem = onSave(name.trim());
        setSaid(problem ? { text: t(`ctpl.problem.${problem}`), error: true } : { text: t("ctpl.saved", { name: name.trim() }) });
        setName(null);
      }}
    >
      <label>
        {t("ctpl.name")}
        <input autoFocus value={name} maxLength={LIMITS.name} onChange={(e) => setName(e.target.value)} />
      </label>
      {exists && <p className="hint">{t("ctpl.exists")}</p>}
      <button className="btn-primary" disabled={!name.trim()}>
        {exists ? t("ctpl.replace") : t("ctpl.save")}
      </button>
      <button type="button" className="btn-ghost" onClick={() => setName(null)}>
        {t("common.cancel")}
      </button>
    </form>
  );
}
