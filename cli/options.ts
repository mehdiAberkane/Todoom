// The options of the `todoom` command: what each one takes, and which command uses it.
// One the command doesn't use is refused, named, before anything is written (TOD-282):
// `todoom claim TOD-1 --column "En cours"` took the card and left it where it was.

import { parseArgs } from "node:util";
import { TodoomError } from "./store";

export const OPTIONS = {
  dir: { type: "string" },
  as: { type: "string" },
  all: { type: "boolean" },
  archived: { type: "boolean" },
  "with-archived": { type: "boolean" },
  done: { type: "string" },
  tested: { type: "string" },
  "to-check": { type: "string" },
  failed: { type: "boolean" },
  column: { type: "string" },
  search: { type: "string" },
  title: { type: "string" },
  description: { type: "string" },
  append: { type: "string" },
  label: { type: "string", multiple: true },
  "create-labels": { type: "boolean" },
  color: { type: "string" },
  "color-by-priority": { type: "string" },
  unlabel: { type: "string", multiple: true },
  priority: { type: "string" },
  "no-priority": { type: "boolean" },
  branch: { type: "string" },
  "no-branch": { type: "boolean" },
  mr: { type: "string" },
  run: { type: "string" },
  "mr-state": { type: "string" },
  "no-mr": { type: "boolean" },
  move: { type: "string" },
  board: { type: "string" },
  "attach-from": { type: "string", multiple: true },
  "allow-immediate-delete": { type: "boolean" },
  "by-hand": { type: "boolean" },
  "read-only": { type: "boolean" },
  "no-destructive": { type: "boolean" },
  conversation: { type: "string" },
  claimed: { type: "string" },
  since: { type: "string" },
  timeout: { type: "string" },
  force: { type: "boolean" },
  shared: { type: "boolean" },
  due: { type: "string" },
  "no-due": { type: "boolean" },
  start: { type: "string" },
  "no-start": { type: "boolean" },
  estimate: { type: "string" },
  "no-estimate": { type: "boolean" },
  remind: { type: "string" },
  "no-remind": { type: "boolean" },
  repeat: { type: "string" },
  "no-repeat": { type: "boolean" },
  "no-color": { type: "boolean" },
  sort: { type: "string" },
  limit: { type: "string" },
  period: { type: "string" },
  who: { type: "string" },
  kind: { type: "string" },
  days: { type: "string" },
  "no-limit": { type: "boolean" },
  "archive-after": { type: "string" },
  "no-archive": { type: "boolean" },
  role: { type: "string" },
  collapse: { type: "boolean" },
  expand: { type: "boolean" },
  key: { type: "string" },
  "no-repo": { type: "boolean" },
  "branch-format": { type: "string" },
  "no-branch-format": { type: "boolean" },
  "on-merge": { type: "string" },
  "merge-column": { type: "string" },
  "dependency-done-at": { type: "string" },
  category: { type: "string" },
  "no-category": { type: "boolean" },
  working: { type: "string" },
  "no-working": { type: "boolean" },
  name: { type: "string" },
  waiting: { type: "boolean" },
  before: { type: "string" },
  after: { type: "string" },
  add: { type: "string", multiple: true },
  check: { type: "string", multiple: true },
  uncheck: { type: "string", multiple: true },
  remove: { type: "string", multiple: true },
  top: { type: "boolean" },
  save: { type: "boolean" },
  csv: { type: "boolean" },
  details: { type: "boolean" },
  template: { type: "string" },
  parent: { type: "string" },
  from: { type: "string" },
  rename: { type: "string" },
  item: { type: "string", multiple: true },
  repo: { type: "string" },
  section: { type: "string" },
  set: { type: "string" },
  replace: { type: "boolean" },
  guide: { type: "boolean" },
  fix: { type: "boolean" },
  host: { type: "string" },
  port: { type: "string" },
  static: { type: "string" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
} as const;

export type Option = keyof typeof OPTIONS;

/** Taken by every command. */
const COMMON: Option[] = ["dir", "as", "by-hand", "help", "version"];

const COLUMN: Option[] = ["sort", "limit", "no-limit", "archive-after", "no-archive", "collapse", "expand", "role", "before", "after"];

/** What each command uses, besides the common ones. « column add »: that action has its own list. */
export const USED: Record<string, Option[]> = {
  serve: ["host", "port", "static"],
  mcp: ["board", "attach-from", "allow-immediate-delete", "read-only", "no-destructive"],
  boards: ["all"],
  categories: [],
  category: ["name", "before", "after"],
  "category create": ["add"],
  "category delete": [],
  info: ["guide", "section", "set", "replace"],
  board: [
    ...(["description", "name", "key", "repo", "no-repo", "branch-format", "no-branch-format", "on-merge", "merge-column", "dependency-done-at"] as const),
    ...(["category", "no-category", "working", "no-working", "color-by-priority", "before", "after"] as const),
  ],
  "board trash": [],
  "board restore": [],
  "board purge": [],
  columns: [],
  column: COLUMN,
  "column rename": [],
  "column move": ["before", "after"],
  "column remove": [],
  labels: [],
  label: [],
  "label add": ["color"],
  priority: [],
  "priority add": ["color"],
  "new-board": ["template", "description", "repo"],
  cards: ["column", "search", "archived", "waiting", "parent"],
  checklist: ["add", "check", "uncheck", "remove"],
  search: ["board", "archived", "with-archived", "label", "priority", "column", "claimed", "since"],
  doctor: ["fix"],
  unstick: [],
  watch: ["timeout", "since"],
  "create-many": ["create-labels", "parent"],
  "link-many": [],
  mine: ["conversation"],
  agent: [],
  settings: [],
  "settings set": ["shared"],
  "settings reset": ["shared"],
  activity: ["period", "board", "who", "kind", "limit"],
  graph: [],
  due: ["days", "board"],
  metrics: [],
  ci: ["run", "limit"],
  next: ["column"],
  show: [],
  create: ["column", "description", "label", "create-labels", "priority", "due", "template", "parent", "item"],
  templates: [],
  "templates save": ["rename", "from", "description", "item", "label", "priority", "no-priority"],
  "templates delete": [],
  update: [
    ...(["title", "description", "append", "label", "create-labels", "unlabel", "priority", "no-priority", "due", "no-due", "branch", "no-branch"] as const),
    ...(["start", "no-start", "estimate", "no-estimate", "remind", "no-remind", "mr", "mr-state", "no-mr", "repeat", "no-repeat", "color", "no-color"] as const),
  ],
  move: ["before", "after", "top", "board"],
  link: [],
  time: [],
  "time-report": [],
  unlink: [],
  claim: ["move", "conversation", "force"],
  release: ["conversation", "force"],
  "hand-back": ["done", "tested", "to-check", "mr", "failed", "column", "conversation"],
  branch: ["save"],
  comment: [],
  "comment edit": [],
  "comment delete": ["force"],
  duplicate: ["board", "column"],
  delete: [],
  attachments: [],
  attach: ["name", "attach-from"],
  detach: [],
  archive: [],
  restore: [],
  export: ["csv", "details"],
  import: ["name", "attach-from"],
  snapshots: [],
  snapshot: [],
  "local-trash": [],
};

/** Same thing, another name: what a command calls an option of its neighbours. */
const LIKELY: Record<string, string[]> = {
  column: ["move"],
  move: ["column"],
  labels: ["label"],
  "add-label": ["label"],
  "remove-label": ["unlabel"],
  text: ["description"],
  body: ["description"],
  name: ["title", "rename"],
  title: ["name"],
  estimation: ["estimate"],
  url: ["repo", "mr"],
  pr: ["mr"],
  "merge-request-url": ["mr"],
};
/** Not an option there, but written another way. */
const INSTEAD: Record<string, string> = {
  "move column": "la colonne se donne sans option : todoom move <carte> <colonne>",
  "update column": "la colonne se change avec todoom move <carte> <colonne>",
  "create title": "le titre se donne sans option : todoom create <tableau> <titre>",
  "create board": "le tableau se donne sans option : todoom create <tableau> <titre>",
};

/** Letters to add, remove or change to go from one word to the other. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** The option that was meant, when one is close enough to say so. */
export function closest(name: string, accepted: readonly string[]): string | undefined {
  const key = name.toLowerCase().replace(/_/g, "-");
  const likely = accepted.find((a) => a === key) ?? LIKELY[key]?.find((a) => accepted.includes(a));
  if (likely) return likely;
  const started = accepted.filter((a) => key.length >= 3 && a.startsWith(key));
  if (started.length === 1) return started[0];
  const [best] = accepted.map((a) => ({ a, d: distance(key, a) })).sort((x, y) => x.d - y.d);
  return best && best.d <= 2 && best.d < Math.min(key.length, best.a.length) / 2 ? best.a : undefined;
}

/** The command as its options are listed: with its action when that one has its own list. */
function formOf(command: string, rest: readonly string[]): string {
  const form = `${command} ${rest[0]}`;
  return rest.length >= 2 && Object.hasOwn(USED, form) ? form : command;
}

function refusal(form: string, names: readonly string[]): TodoomError {
  const used: readonly string[] = USED[form];
  const each = names.map((name) => {
    const instead = INSTEAD[`${form} ${name}`];
    const meant = instead ? undefined : closest(name, [...used, ...COMMON]);
    return `--${name}${instead ? ` (${instead})` : meant ? ` (tu voulais dire --${meant} ?)` : ""}`;
  });
  const takes = used.length ? `accepte ${used.map((u) => `--${u}`).join(", ")}` : "n'a pas d'option à elle";
  return new TodoomError(`Option${names.length > 1 ? "s inconnues" : " inconnue"} pour « ${form} » : ${each.join(", ")}. Cette commande ${takes}. Rien n'a été fait.`);
}

/** Refuses an option no command has. */
export function refuseUnknown(argv: string[]): void {
  const { tokens, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: false, tokens: true });
  const unknown = tokens.flatMap((t) => (t.kind === "option" && !Object.hasOwn(OPTIONS, t.name) ? [t] : []));
  if (!unknown.length) return;
  // « -x », or a text that starts with a dash: its letters are not options to name one by one.
  const short = unknown.find((t) => !t.rawName.startsWith("--"));
  if (short) throw new TodoomError(`Option inconnue : ${short.rawName}. Un texte qui commence par un tiret se met à la fin, après « -- ». Rien n'a été fait.`);
  const names = [...new Set(unknown.map((t) => t.name))];
  const [command, ...rest] = positionals;
  if (command && Object.hasOwn(USED, command)) throw refusal(formOf(command, rest), names);
  throw new TodoomError(`Option${names.length > 1 ? "s inconnues" : " inconnue"} : ${names.map((n) => `--${n}`).join(", ")}. Voir todoom --help`);
}

/** Refuses an option this command does nothing with; an unknown command says so itself. */
export function refuseUnused(command: string, rest: readonly string[], given: readonly string[]): void {
  if (!Object.hasOwn(USED, command)) return;
  const form = formOf(command, rest);
  const extra = given.filter((name) => ![...USED[form], ...COMMON].includes(name as Option));
  if (extra.length) throw refusal(form, extra);
}
