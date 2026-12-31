// What the release's sign job does around the signer (TOD-309), in plain node: nothing
// from node_modules runs here.
//   node scripts/updateFeed.mjs files <dir> <version>   checks that the build jobs handed
//     over these files and no other, and prints those to sign, one per line
//   node scripts/updateFeed.mjs feed <dir> <version> <tauri.conf.json>   checks every
//     signature as an installed Todoom does, with the public key of that file, then
//     writes <dir>/latest.json (NOTES: what is new; GITHUB_REPOSITORY)
import { createHash, createPublicKey, verify } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The signed files of a version, and the platforms of latest.json each one serves. */
export const updates = (version) => ({
  [`Todoom_${version}_x64_en-US.msi`]: ["windows-x86_64", "windows-x86_64-msi"],
  [`Todoom_${version}_universal.app.tar.gz`]: ["darwin-aarch64", "darwin-x86_64", "darwin-universal", "darwin-aarch64-app", "darwin-x86_64-app", "darwin-universal-app"],
  [`Todoom_${version}_amd64.AppImage`]: ["linux-x86_64", "linux-x86_64-appimage"],
  [`Todoom_${version}_amd64.deb`]: ["linux-x86_64-deb"],
});

/** What the build jobs hand over: the files to sign, and the Mac's first installer. */
export function checkFiles(names, version) {
  const wanted = [...Object.keys(updates(version)), `Todoom_${version}_universal.dmg`];
  const missing = wanted.filter((n) => !names.includes(n));
  const extra = names.filter((n) => !wanted.includes(n));
  if (missing.length || extra.length) throw new Error(`Fichiers de la construction : manquants [${missing.join(", ")}], inattendus [${extra.join(", ")}]`);
}

const text = (base64) => Buffer.from(base64, "base64").toString("utf8");
// An Ed25519 public key as node reads it: this header, then its 32 bytes.
const publicKey = (raw) => createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), raw]), format: "der", type: "spki" });

/**
 * Why an installed Todoom would refuse `data`, or null: minisign's check, then the version
 * the signature names (requireSignedVersion), as tauri-plugin-updater does both.
 */
export function refusal(data, signature, pubkey, version) {
  const key = Buffer.from(text(pubkey).split("\n")[1] ?? "", "base64");
  const [, line = "", comment = "", global = ""] = text(signature).split("\n");
  const sig = Buffer.from(line, "base64");
  if (key.length !== 42 || sig.length !== 74) return "clé ou signature illisible";
  if (!sig.subarray(2, 10).equals(key.subarray(2, 10))) return "signé avec une autre clé que celle des applications installées";
  const pub = publicKey(key.subarray(10));
  const signed = sig.subarray(0, 2).toString() === "ED" ? createHash("blake2b512").update(data).digest() : data;
  if (!verify(null, signed, pub, sig.subarray(10))) return "signature fausse";
  const trusted = comment.replace(/^trusted comment: /, "").replace(/\r$/, "");
  if (!verify(null, Buffer.concat([sig.subarray(10), Buffer.from(trusted)]), pub, Buffer.from(global, "base64"))) return "commentaire signé faux";
  const named = trusted.split("\t").find((f) => f.startsWith("version:"))?.slice("version:".length);
  return named === version ? null : `signé pour la version ${named ?? "(aucune)"}, pas ${version}`;
}

/** latest.json, which the app reads; the publish job adds the notes of earlier versions. */
export function feed({ version, repository, notes, date, signatures }) {
  const platforms = {};
  for (const [name, keys] of Object.entries(updates(version)))
    for (const key of keys) platforms[key] = { signature: signatures[name], url: `https://github.com/${repository}/releases/download/v${version}/${name}` };
  return { version, notes, pub_date: date, platforms };
}

function main([what, dir, version, conf]) {
  if (what === "files") {
    checkFiles(readdirSync(dir), version);
    return console.log(Object.keys(updates(version)).join("\n"));
  }
  if (what !== "feed" || !conf) throw new Error("Usage : updateFeed.mjs files <dossier> <version> | feed <dossier> <version> <tauri.conf.json>");
  const pubkey = JSON.parse(readFileSync(conf, "utf8")).plugins.updater.pubkey;
  const signatures = {};
  for (const name of Object.keys(updates(version))) {
    signatures[name] = readFileSync(join(dir, `${name}.sig`), "utf8").trim();
    const why = refusal(readFileSync(join(dir, name)), signatures[name], pubkey, version);
    if (why) throw new Error(`${name} : ${why}`);
    console.log(`${name} : signature valide`);
  }
  const out = feed({ version, repository: process.env.GITHUB_REPOSITORY, notes: (process.env.NOTES ?? "").trim(), date: new Date().toISOString(), signatures });
  writeFileSync(join(dir, "latest.json"), JSON.stringify(out, null, 2) + "\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.log(`::error::${e.message}`);
    process.exit(1);
  }
}
