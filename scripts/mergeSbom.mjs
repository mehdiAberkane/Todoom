// Adds the packages bundled at build time (scripts/bundledPackages.mjs) to the Docker
// image's SBOM made by Syft, which can't see them (TOD-209). Used by release.yml:
//   node scripts/mergeSbom.mjs <image.cdx.json> <bundled.cdx.json>...
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The image's SBOM with the bundled packages after Syft's components, once each, never in place of one of them. */
export function mergeSbom(image, ...bundled) {
  const have = new Set((image.components ?? []).map((c) => c.purl).filter(Boolean));
  const added = [];
  for (const c of bundled.flatMap((b) => b.components ?? [])) {
    if (!c.purl || have.has(c.purl)) continue;
    have.add(c.purl);
    added.push(c);
  }
  return { ...image, components: [...(image.components ?? []), ...added] };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [imagePath, ...others] = process.argv.slice(2);
  const read = (p) => JSON.parse(readFileSync(p, "utf8"));
  const merged = mergeSbom(read(imagePath), ...others.map(read));
  const names = new Set(merged.components.map((c) => c.name));
  const missing = ["@modelcontextprotocol/sdk", "ajv", "zod", "react"].filter((n) => !names.has(n));
  if (missing.length) {
    console.error(`::error::absents du SBOM de l'image : ${missing.join(", ")}`);
    process.exit(1);
  }
  writeFileSync(imagePath, `${JSON.stringify(merged, null, 2)}\n`);
  console.log(`SBOM de l'image : ${merged.components.length} composants, paquets embarqués compris.`);
}
