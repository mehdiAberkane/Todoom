// The local trash on disk (TOD-260), for the command, its MCP server and `todoom
// serve`. Same layout as the app's (src-tauri/src/local_trash.rs): one folder per
// deletion, entry.json and the removed files under data/. The rules are in
// src/lib/localTrash.ts.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BilingualError } from "../src/lib/bilingual";
import { clipLabel, isTrashName, isTrashPath, kindOfPaths, parseTrashEntry, trashKindOf, trashName, trashToPrune, type TrashEntry } from "../src/lib/localTrash";

export class TrashError extends BilingualError {}

/** Copies a file or a folder, links neither followed nor copied; gives the bytes copied. */
function copyTree(from: string, to: string): number {
  const stat = lstatSync(from, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink()) return 0;
  if (stat.isDirectory()) {
    mkdirSync(to, { recursive: true });
    return readdirSync(from).reduce((n, name) => n + copyTree(join(from, name), join(to, name)), 0);
  }
  if (!stat.isFile()) return 0;
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  return stat.size;
}

/** The files of a folder (or the file itself), as paths relative to `base`, links left out. */
function filesUnder(base: string, rel: string, out: string[] = []): string[] {
  const path = join(base, ...rel.split("/"));
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink()) return out;
  if (stat.isDirectory()) for (const name of readdirSync(path)) filesUnder(base, `${rel}/${name}`, out);
  else if (stat.isFile()) out.push(rel);
  return out;
}

export interface TrashWho {
  host: string;
  agent?: string;
}

export class LocalTrash {
  /**
   * @param dir the trash folder (outside the data folder).
   * @param refuse throws when a path of the data folder goes through a link.
   */
  constructor(
    readonly dir: string,
    private readonly refuse: (target: string) => void = () => {},
  ) {}

  private entryFile = (name: string) => join(this.dir, name, "entry.json");

  private read(name: string): TrashEntry | null {
    try {
      return parseTrashEntry(name, readFileSync(this.entryFile(name), "utf8"));
    } catch {
      return null;
    }
  }

  /**
   * Copies the paths of the data folder `root` into a deletion, before the caller
   * removes them. With `group`, the paths join that deletion (a card and its
   * comments, deleted in several steps). A copy that fails throws: then nothing is
   * removed. Paths already gone are left out; none left, nothing is written.
   */
  keep(root: string, paths: string[], opts: { label: string; by: TrashWho; group?: string; now?: Date }): string | null {
    const wanted = paths.filter((p) => existsSync(join(root, ...p.split("/"))));
    if (!wanted.length) return null;
    for (const p of wanted) if (!isTrashPath(p)) throw new TrashError(`Corbeille locale : ${p} n'est pas un chemin de tableau.`, `Local trash: ${p} is not a path of a board.`);
    const name = opts.group && isTrashName(opts.group) ? opts.group : trashName(opts.now);
    const before = this.read(name);
    let size = before?.size ?? 0;
    for (const p of wanted) {
      const from = join(root, ...p.split("/"));
      this.refuse(from);
      size += copyTree(from, join(this.dir, name, "data", ...p.split("/")));
    }
    const all = [...new Set([...(before?.paths ?? []), ...wanted])];
    const first = trashKindOf(all[0]!);
    const entry: Omit<TrashEntry, "name"> = {
      kind: kindOfPaths(all),
      label: clipLabel(before?.label || opts.label),
      boardId: first.boardId,
      cardId: first.cardId,
      deletedAt: before?.deletedAt ?? (opts.now ?? new Date()).toISOString(),
      by: opts.by.agent ? { host: opts.by.host, agent: opts.by.agent } : { host: opts.by.host },
      paths: all,
      size,
    };
    const file = this.entryFile(name);
    writeFileSync(`${file}.tmp`, JSON.stringify(entry, null, 2));
    renameSync(`${file}.tmp`, file);
    this.prune(name);
    return name;
  }

  /** Drops what is past its 30 days, then the oldest while over the size limit; `keep` always stays. */
  prune(keep?: string, now = Date.now()) {
    for (const old of trashToPrune(this.entries(false), now)) if (old !== keep) rmSync(join(this.dir, old), { recursive: true, force: true });
  }

  private entries(prune: boolean): TrashEntry[] {
    if (prune) this.prune();
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && isTrashName(e.name))
      .map((e) => this.read(e.name))
      .filter((e): e is TrashEntry => !!e)
      .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt) || b.name.localeCompare(a.name));
  }

  /** The deletions still kept, newest first (the expired ones dropped on the way). */
  list(): TrashEntry[] {
    return this.entries(true);
  }

  find(name: string): TrashEntry {
    const entry = isTrashName(name.trim()) ? this.read(name.trim()) : null;
    if (!entry) {
      const names = this.list().map((e) => e.name);
      throw new TrashError(`« ${name} » n'est pas dans la corbeille locale${names.length ? ` (${names.slice(0, 5).join(", ")}${names.length > 5 ? "…" : ""})` : " : elle est vide"}.`, `“${name}” is not in the local trash.`);
    }
    return entry;
  }

  /**
   * Puts a deletion's files back where they were, then drops it from the trash.
   * Refused, before anything is written, when one of them is there again (a file
   * is never overwritten).
   */
  restore(root: string, name: string): { restored: string; label: string; files: number } {
    const entry = this.find(name);
    const base = join(this.dir, entry.name, "data");
    const files = entry.paths.flatMap((p) => filesUnder(base, p)).filter(isTrashPath);
    for (const rel of files) {
      const target = join(root, ...rel.split("/"));
      this.refuse(target);
      if (existsSync(target)) throw new TrashError(`Restauration refusée : ${rel} existe déjà dans le dossier Todoom, rien n'a été remis.`, `Restore refused: ${rel} already exists in the Todoom folder, nothing was put back.`);
    }
    for (const rel of files) {
      const target = join(root, ...rel.split("/"));
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(base, ...rel.split("/")), `${target}.tmp-restore`);
      renameSync(`${target}.tmp-restore`, target);
    }
    rmSync(join(this.dir, entry.name), { recursive: true, force: true });
    return { restored: entry.name, label: entry.label, files: files.length };
  }

  /** Deletes one deletion for good, or all of them. */
  empty(name?: string): { removed: number } {
    const names = name ? [this.find(name).name] : this.entries(false).map((e) => e.name);
    for (const n of names) rmSync(join(this.dir, n), { recursive: true, force: true });
    return { removed: names.length };
  }
}
