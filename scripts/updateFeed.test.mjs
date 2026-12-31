import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkFiles, feed, refusal, updates } from "./updateFeed.mjs";

const b64 = (x) => Buffer.from(x).toString("base64");
/** A minisign pair and signer, in the form Tauri writes them. */
function signer(id = "12345678") {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return {
    pubkey: b64(`untrusted comment: minisign public key\n${b64(Buffer.concat([Buffer.from(`Ed${id}`), raw]))}\n`),
    sign(data, comment) {
      const sig = sign(null, createHash("blake2b512").update(data).digest(), privateKey);
      const global = sign(null, Buffer.concat([sig, Buffer.from(comment)]), privateKey);
      return b64(`untrusted comment: signature\n${b64(Buffer.concat([Buffer.from(`ED${id}`), sig]))}\ntrusted comment: ${comment}\n${b64(global)}\n`);
    },
  };
}

describe("the update feed of a release (TOD-309)", () => {
  const data = Buffer.from("installer");
  const comment = "timestamp:1\tfile:a.msi\tversion:1.2.3";

  it("accepts what an installed Todoom accepts, and nothing else", () => {
    const s = signer();
    const good = s.sign(data, comment);
    expect(refusal(data, good, s.pubkey, "1.2.3")).toBeNull();
    expect(refusal(Buffer.from("other"), good, s.pubkey, "1.2.3")).toMatch(/fausse/);
    expect(refusal(data, good, s.pubkey, "1.2.4")).toMatch(/version 1\.2\.3/);
    expect(refusal(data, s.sign(data, "timestamp:1"), s.pubkey, "1.2.3")).toMatch(/aucune/);
    expect(refusal(data, good, signer("87654321").pubkey, "1.2.3")).toMatch(/autre clé/);
    expect(refusal(data, good, signer().pubkey, "1.2.3")).toMatch(/fausse/);
    // The version changed after the signature.
    const forged = b64(Buffer.from(good, "base64").toString().replace("version:1.2.3", "version:1.2.4"));
    expect(refusal(data, forged, s.pubkey, "1.2.4")).toMatch(/commentaire/);
    expect(refusal(data, "", s.pubkey, "1.2.3")).toMatch(/illisible/);
  });

  it("takes the very files of the version", () => {
    const names = [...Object.keys(updates("1.2.3")), "Todoom_1.2.3_universal.dmg"];
    expect(() => checkFiles(names, "1.2.3")).not.toThrow();
    expect(() => checkFiles(names.slice(1), "1.2.3")).toThrow(/manquants \[Todoom_1\.2\.3_x64_en-US\.msi\]/);
    expect(() => checkFiles([...names, "autre.exe"], "1.2.3")).toThrow(/inattendus \[autre\.exe\]/);
  });

  it("gives each platform its file and signature", () => {
    const signatures = Object.fromEntries(Object.keys(updates("1.2.3")).map((n) => [n, `sig ${n}`]));
    const out = feed({ version: "1.2.3", repository: "a/b", notes: "Neuf", date: "2026-12-31T00:00:00.000Z", signatures });
    expect(out).toMatchObject({ version: "1.2.3", notes: "Neuf", pub_date: "2026-12-31T00:00:00.000Z" });
    // The platforms of the releases made by tauri-action, up to v0.41.0.
    expect(Object.keys(out.platforms).sort()).toEqual(["darwin-aarch64", "darwin-aarch64-app", "darwin-universal", "darwin-universal-app", "darwin-x86_64", "darwin-x86_64-app", "linux-x86_64", "linux-x86_64-appimage", "linux-x86_64-deb", "windows-x86_64", "windows-x86_64-msi"]);
    expect(out.platforms["linux-x86_64"]).toEqual({ signature: "sig Todoom_1.2.3_amd64.AppImage", url: "https://github.com/a/b/releases/download/v1.2.3/Todoom_1.2.3_amd64.AppImage" });
  });
});
