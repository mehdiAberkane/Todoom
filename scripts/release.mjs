// Publishes a new Todoom version: bumps the version everywhere on a release/vX
// branch, opens a pull request that merges itself once the checks pass (main is
// protected: nothing is pushed to it directly), waits for it, then tags the
// merged commit. The tag triggers .github/workflows/release.yml, which builds and
// publishes the update that the app offers to install, with the version's
// section of docs/notes-de-version.md (« Prochaine version », renamed here).
//
//   npm run release            -> 0.2.0 becomes 0.2.1
//   npm run release minor      -> 0.2.0 becomes 0.3.0
//   npm run release major      -> 0.2.0 becomes 1.0.0
//   npm run release 1.4.2      -> exact version

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { nameNext, NOTES_FILE } from "./releaseNotes.mjs";

// git with its arguments as a list: nothing goes through a shell.
const git = (...args) => execFileSync("git", args, { stdio: "inherit" });
const gitRead = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const gh = (...args) => execFileSync("gh", args, { encoding: "utf8" }).trim();
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

if (gitRead("status", "--porcelain")) {
  console.error("Des modifications ne sont pas commitées : commite-les avant de publier une version.");
  process.exit(1);
}
if (gitRead("branch", "--show-current") !== "main") {
  console.error("Une version se publie depuis main : git switch main.");
  process.exit(1);
}
git("pull", "-q", "--ff-only");

const conf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
const [major, minor, patch] = conf.version.split(".").map(Number);
const arg = process.argv[2] ?? "patch";
const next = {
  patch: `${major}.${minor}.${patch + 1}`,
  minor: `${major}.${minor + 1}.0`,
  major: `${major + 1}.0.0`,
}[arg] ?? arg;

if (!/^\d+\.\d+\.\d+$/.test(next)) {
  console.error(`Version invalide : ${arg}`);
  process.exit(1);
}

const edit = (file, from, to) => {
  const text = readFileSync(file, "utf8");
  if (!from.test(text)) throw new Error(`Version introuvable dans ${file}`);
  writeFileSync(file, text.replace(from, to));
};
const quoted = (v) => `"version": "${v}"`;
edit("src-tauri/tauri.conf.json", /"version": "[^"]+"/, quoted(next));
edit("package.json", /"version": "[^"]+"/, quoted(next));
edit("package-lock.json", /("name": "todoom",\s*"version": )"[^"]+"/g, `$1"${next}"`);
edit("src-tauri/Cargo.toml", /^version = "[^"]+"/m, `version = "${next}"`);
edit("src-tauri/Cargo.lock", /(name = "todoom"\r?\nversion = )"[^"]+"/, `$1"${next}"`);
// The Docker image this release publishes (release.yml), which compose.yaml runs.
edit("compose.yaml", /(image: ghcr\.io\/mehdiaberkane\/todoom:)\S+/, `$1${next}`);

// The notes written for this version take its number: the release publishes them (release.yml).
const notes = nameNext(readFileSync(NOTES_FILE, "utf8"), next);
if (notes) writeFileSync(NOTES_FILE, notes);
else console.log(`Pas de notes pour cette version (section « Prochaine version » de ${NOTES_FILE}) : la release gardera la phrase habituelle.`);

console.log(`${conf.version} -> ${next}`);
const branch = `release/v${next}`;
git("switch", "-q", "-c", branch);
git("add", "src-tauri/tauri.conf.json", "package.json", "package-lock.json", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock", "compose.yaml", NOTES_FILE);
git("commit", "-q", "-m", `Release v${next}`);
git("push", "-q", "-u", "origin", branch);
gh("pr", "create", "--base", "main", "--head", branch, "--title", `Release v${next}`, "--body", `Version ${next} : le tag v${next} sera posé sur le commit fusionné.`);
gh("pr", "merge", branch, "--auto", "--squash");
console.log("\nPR ouverte en auto-merge : elle se fusionne quand la CI est verte (~10 min)…");

// Waits for the merge (45 minutes at most): the tag goes on the merged commit, not the branch's.
let merged = null;
for (let i = 0; i < 135 && !merged; i++) {
  const pr = JSON.parse(gh("pr", "view", branch, "--json", "state,mergeCommit"));
  if (pr.state === "MERGED") merged = pr.mergeCommit.oid;
  else if (pr.state === "CLOSED") {
    console.error("La PR a été fermée sans être fusionnée : pas de version.");
    process.exit(1);
  } else sleep(20_000);
}
if (!merged) {
  console.error(`La PR n'est pas fusionnée après 45 minutes. Une fois fusionnée : git switch main, git pull, git tag v${next} <commit>, git push origin v${next}.`);
  process.exit(1);
}
git("switch", "-q", "main");
git("pull", "-q", "--ff-only");
git("branch", "-q", "-D", branch);
git("tag", `v${next}`, merged);
git("push", "origin", `v${next}`);
console.log(`\nv${next} est partie : GitHub compile Windows, Mac et Linux et publie l'image Docker, puis Todoom proposera la mise à jour.`);
console.log("Suivi : https://github.com/mehdiAberkane/Todoom/actions");
