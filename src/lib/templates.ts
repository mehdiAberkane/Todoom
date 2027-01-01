// Templates: what a new board starts with, and the outline a new card can start from.

import type { Board, Card, Column, CustomTemplate, Label, Priority } from "../types";
import { DONE_ARCHIVE_DAYS } from "./autoArchive";
import { t } from "./i18n";
import { uid } from "./ids";
import { columnRole, takeColumn } from "./links";
import { prioritiesOf, priorityOf } from "./priority";
import { LABEL_COLORS } from "./utils";
import { LIMITS } from "./validate";

/** "simple", "dev", or "copy:<board id>" to start from an existing board's columns, labels and priorities. */
export type BoardTemplate = string;

export interface BoardSetup {
  columns: Omit<Column, "id">[];
  labels: Omit<Label, "id">[];
  priorities?: Omit<Priority, "id">[];
  description?: string;
}

const BACKLOG_NAMES = ["backlog", "backlogs", "idees", "ideas"];

/** What a column is for, as far as its role or its name tells; the user says it for the others. */
function columnMeaning(column: Pick<Column, "name" | "role">): "todo" | "doing" | "review" | "done" | "abandoned" | "backlog" | "other" {
  const role = columnRole(column);
  if (role !== "todo" || takeColumn([column])) return role;
  return column.name === t("tpl.todo") ? "todo" : BACKLOG_NAMES.includes(plain(column.name)) ? "backlog" : "other";
}

/** A context page to fill in, whose columns are the board's. */
const blankContext = (columns: Pick<Column, "name" | "role">[]) =>
  t("tpl.devContext", { columns: columns.map((c) => t(`tpl.column.${columnMeaning(c)}`, { name: c.name })).join("\n") });

/** The set-up of a new board, in the language in use. Ids are given when the board is made. */
export function boardSetup(template: BoardTemplate, boards: Board[]): BoardSetup {
  if (template.startsWith("copy:")) {
    const source = boards.find((b) => b.id === template.slice(5));
    if (source) {
      // Columns (with their collapsed flag and limit), labels and priorities; not the cards, nor the
      // context: an agent would follow the other project's rules, in its repository (TOD-341).
      return {
        columns: source.columns.map(({ id: _id, ...c }) => c),
        labels: source.labels.map(({ id: _id, ...l }) => l),
        ...(source.priorities ? { priorities: source.priorities.map(({ id: _id, ...p }) => p) } : {}),
        description: blankContext(source.columns),
      };
    }
  }
  if (template === "dev") {
    const columns = [
      { name: t("tpl.todo") },
      { name: t("tpl.doing") },
      { name: t("tpl.review") },
      { name: t("tpl.done"), collapsed: true, archiveAfter: DONE_ARCHIVE_DAYS },
      { name: t("tpl.backlog"), collapsed: true },
    ];
    return {
      columns,
      labels: [
        { name: t("tpl.bug"), color: LABEL_COLORS[0] },
        { name: t("tpl.feature"), color: LABEL_COLORS[5] },
        { name: t("tpl.security"), color: LABEL_COLORS[6] },
        { name: t("tpl.quality"), color: LABEL_COLORS[4] },
        { name: t("tpl.performance"), color: LABEL_COLORS[1] },
        // The same pink on every board (TOD-120).
        { name: t("tpl.audit"), color: LABEL_COLORS[7] },
      ],
      description: blankContext(columns),
    };
  }
  return {
    // Done is folded and archives its cards after a month, as in the development set-up: finished cards pile up there.
    columns: [{ name: t("default.todo") }, { name: t("default.doing") }, { name: t("default.done"), collapsed: true, archiveAfter: DONE_ARCHIVE_DAYS }],
    labels: [
      { name: t("default.urgent"), color: LABEL_COLORS[0] },
      { name: t("default.bug"), color: LABEL_COLORS[1] },
      { name: t("default.idea"), color: LABEL_COLORS[6] },
      { name: t("default.personal"), color: LABEL_COLORS[3] },
      { name: t("tpl.audit"), color: LABEL_COLORS[7] },
    ],
  };
}

/** What a new board starts from when nothing is chosen: the development set-up (the Todoom board's columns). */
export const DEFAULT_TEMPLATE: BoardTemplate = "dev";

/** The template chosen in the settings for new boards, if it still exists (a copied board may be gone). */
export function defaultTemplate(chosen: string | undefined, boards: Board[]): BoardTemplate {
  if (chosen === "simple" || chosen === "dev") return chosen;
  if (chosen?.startsWith("copy:") && boards.some((b) => b.id === chosen.slice(5))) return chosen;
  return DEFAULT_TEMPLATE;
}

/** The new board's own fields from a set-up, every column, label and level with a fresh id. */
export function fromSetup(setup: BoardSetup): Pick<Board, "columns" | "labels" | "priorities" | "description"> {
  return {
    columns: setup.columns.map((c) => ({ ...c, id: uid() })),
    labels: setup.labels.map((l) => ({ ...l, id: uid() })),
    ...(setup.priorities ? { priorities: setup.priorities.map((p) => ({ ...p, id: uid() })) } : {}),
    ...(setup.description ? { description: setup.description } : {}),
  };
}

export type CardTemplate = "bug" | "feature" | "audit";
export const CARD_TEMPLATES: CardTemplate[] = ["bug", "feature", "audit"];

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
/** Label names a card template looks for on the board, any language. */
const TEMPLATE_LABELS: Record<CardTemplate, string[]> = {
  bug: ["bug"],
  feature: ["fonctionnalite", "feature"],
  audit: ["audit", "securite", "security"],
};

/**
 * A card from a template: its description outline, and the board's matching
 * label (the first found) added. Its title and the rest are kept.
 */
export function applyTemplate(card: Card, template: CardTemplate | CustomTemplate, board: Board): Card {
  if (typeof template !== "string") return applyCustom(card, template, board);
  const wanted = TEMPLATE_LABELS[template];
  const label = board.labels.find((l) => wanted.includes(plain(l.name)));
  return {
    ...card,
    description: t(`tpl.card.${template}`),
    labels: label && !card.labels.includes(label.id) ? [...card.labels, label.id] : card.labels,
  };
}

/** The same name for a template, a label or a priority: case and accents aside. */
export const sameName = (a: string, b: string) => plain(a) === plain(b);

/** The user's template on a card: what the board doesn't have (label, priority) is left out, never refused (TOD-192). */
function applyCustom(card: Card, template: CustomTemplate, board: Board): Card {
  const labels = board.labels.filter((l) => template.labels.some((name) => sameName(name, l.name))).map((l) => l.id);
  const priority = template.priority ? prioritiesOf(board).find((p) => sameName(p.name, template.priority!)) : undefined;
  const known = new Set(card.checklist.map((i) => i.text));
  return {
    ...card,
    description: template.description || card.description,
    labels: [...new Set([...card.labels, ...labels])],
    priority: priority?.id ?? card.priority,
    checklist: [...card.checklist, ...template.checklist.filter((text) => !known.has(text)).map((text) => ({ id: uid(), text, done: false }))],
  };
}

/** A template made of a card: its description, its checklist unchecked, its labels and priority by name. */
export function templateOf(card: Card, board: Board, name: string): CustomTemplate {
  const priority = priorityOf(board, card)?.name;
  return {
    name,
    description: card.description,
    checklist: card.checklist.map((i) => i.text),
    labels: board.labels.filter((l) => card.labels.includes(l.id)).map((l) => l.name),
    ...(priority ? { priority } : {}),
  };
}

/** The list with `template` in the place of the one called `was`, or of its own name, else at the end. */
export function putTemplate(templates: CustomTemplate[], template: CustomTemplate, was: string | null = null): CustomTemplate[] {
  const checklist = [...new Set(template.checklist.map((text) => text.trim()).filter(Boolean))];
  const clean = { ...template, name: template.name.trim(), checklist };
  const at = templates.findIndex((x) => sameName(x.name, was ?? clean.name));
  return at < 0 ? [...templates, clean] : templates.map((x, i) => (i === at ? clean : x));
}

/** All the templates are in settings.json, read with the board: they must stay small. */
export const MAX_TEMPLATES = 50;
export const MAX_TEMPLATES_TEXT = 1_000_000;

/** Why a list of templates can't be kept, or null. */
export function checkTemplates(templates: CustomTemplate[]): "name" | "long" | "full" | "big" | null {
  if (templates.some((x) => !x.name)) return "name";
  if (templates.some((x) => x.name.length > LIMITS.name || x.description.length > LIMITS.text || x.checklist.length > LIMITS.items || x.checklist.some((i) => i.length > LIMITS.itemText))) return "long";
  if (templates.length > MAX_TEMPLATES) return "full";
  return JSON.stringify(templates).length > MAX_TEMPLATES_TEXT ? "big" : null;
}
