// Which files an agent may attach (TOD-149) or import as a board (TOD-312). What it reads
// on the cards is written by whoever can write the shared folder: a trapped text
// must not make it copy a key of this computer into that folder.

import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, parse, relative, resolve, sep } from "node:path";
import { TodoomError } from "./store";

/** Folders of keys and credentials, refused wherever they are. */
const SECRET_FOLDERS = [".ssh", ".aws", ".gnupg"];
/** Names of keys and environment files, refused even inside an allowed folder. */
const SECRET_EXTENSIONS = [".pem", ".key", ".pfx", ".p12", ".ppk", ".kdbx", ".env"];
const looksSecret = (name: string) => {
  const n = name.toLowerCase();
  return n.startsWith(".") || n.startsWith("id_") || SECRET_EXTENSIONS.some((e) => n.endsWith(e));
};

/** Every link and junction followed; null for a path that doesn't exist. */
const real = (path: string) => {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
};

/** The path of `file` from `folder`, or null when it is not inside. */
const within = (folder: string, file: string) => {
  const rel = relative(folder, file);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? null : rel;
};

/**
 * The folders given with `--attach-from`; without any, the folder the server was
 * started in, unless that is the whole disk or holds the user's own folder (an
 * app that starts it from nowhere in particular): then none.
 */
export function attachRoots(given: string[] | undefined, cwd = process.cwd(), home = homedir()): string[] {
  if (given?.length) return given.map((d) => resolve(cwd, d));
  const here = real(cwd);
  if (!here || here === parse(here).root || within(here, real(home) ?? home) !== null) return [];
  return [here];
}

/**
 * The real path of a file an agent may attach or import: inside an allowed folder
 * once every link is followed, neither hidden nor named like a key. Throws
 * otherwise.
 */
export function attachable(file: string, roots: string[], use: "attach" | "import" = "attach"): string {
  const how = `Démarre le serveur avec « todoom mcp --attach-from <dossier> », ou ${use === "attach" ? "joins" : "importe"} le fichier depuis l'application.`;
  if (!roots.length) throw new TodoomError(`Aucun dossier n'est autorisé pour ${use === "attach" ? "les pièces jointes" : "l'import"}. ${how}`);
  const target = real(resolve(roots[0], file));
  if (!target || !statSync(target).isFile()) throw new TodoomError(`Fichier introuvable : ${file}`);
  const inside = roots.map((r) => real(r)).map((r) => (r ? within(r, target) : null)).find((rel) => rel !== null);
  if (inside === undefined || inside === null)
    throw new TodoomError(`Fichier hors des dossiers autorisés (${roots.join(", ")}) : ${file}. ${how}`);
  const secret =
    target.split(sep).some((part) => SECRET_FOLDERS.includes(part.toLowerCase())) ||
    inside.split(sep).some(looksSecret);
  if (secret) throw new TodoomError(`Fichier caché ou qui ressemble à une clé : un agent ne le ${use === "attach" ? "joint" : "lit"} pas (${file}).`);
  return target;
}
