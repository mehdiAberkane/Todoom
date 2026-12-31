// The snapshots' files on this computer, for the command and `todoom serve`: gzip since
// TOD-319 (<name>.json.gz, five times smaller), plain JSON before it (<name>.json), both
// read and restored. The app does the same (snapshots.rs).
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

const FILE = /^([A-Za-z0-9_-]{1,80})\.json(\.gz)?$/;
const paths = (dir: string, name: string) => [join(dir, `${name}.json.gz`), join(dir, `${name}.json`)];

/** The file of a snapshot, null when there is none. */
export const snapshotFile = (dir: string, name: string): string | null => paths(dir, name).find((path) => existsSync(path)) ?? null;

/** The snapshots of a folder, newest first, with their size on the disk. */
export function snapshotFiles(dir: string): { name: string; size: number }[] {
  if (!existsSync(dir)) return [];
  const sizes = new Map<string, number>();
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const [, name, gz] = (e.isFile() && FILE.exec(e.name)) || [];
    if (name && (gz || !sizes.has(name))) sizes.set(name, lstatSync(join(dir, e.name)).size);
  }
  return [...sizes].map(([name, size]) => ({ name, size })).sort((a, b) => (a.name < b.name ? 1 : -1));
}

/** A snapshot's text; null when it takes more than `max`, even once unpacked: a small file can hold a huge one. */
export function readSnapshotFile(path: string, max: number): string | null {
  const fd = openSync(path, "r");
  let bytes: Buffer;
  try {
    if (fstatSync(fd).size > max) return null;
    bytes = readFileSync(fd);
  } finally {
    closeSync(fd);
  }
  if (!path.endsWith(".gz")) return bytes.toString("utf8");
  try {
    return gunzipSync(bytes, { maxOutputLength: max }).toString("utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") return null;
    return ""; // damaged: refused as any text that isn't a snapshot
  }
}

/** Writes a snapshot through a temporary file, so none is ever half there. */
export function writeSnapshotFile(dir: string, name: string, text: string) {
  mkdirSync(dir, { recursive: true });
  const [target, plain] = paths(dir, name);
  const tmp = `${target}.${process.pid}.tmp`;
  rmSync(tmp, { force: true, recursive: true });
  writeFileSync(tmp, gzipSync(text), { flag: "wx" });
  renameSync(tmp, target);
  rmSync(plain, { force: true });
}

export function removeSnapshotFile(dir: string, name: string) {
  for (const path of paths(dir, name)) rmSync(path, { force: true });
}
