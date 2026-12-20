// Checks that todoom.mjs holds only the packages expected (TOD-209): a new one, or a web
// module of the MCP SDK (express, hono…), fails the CI until it is looked at and added here.
// Run after `npm run build:cli`.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const EXPECTED = ["@modelcontextprotocol/sdk", "ajv", "ajv-formats", "fast-deep-equal", "fast-uri", "json-schema-traverse", "zod", "zod-to-json-schema"];

/** What differs from the expected list: the packages added, and those gone. */
export function compare(found, expected = EXPECTED) {
  return { added: found.filter((n) => !expected.includes(n)), gone: expected.filter((n) => !found.includes(n)) };
}

// Run as a script (not imported by its test).
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const sbom = JSON.parse(readFileSync(new URL("../dist-cli/todoom.cdx.json", import.meta.url), "utf8"));
  const found = sbom.components.map((c) => c.name);
  const { added, gone } = compare(found);
  if (added.length || gone.length) {
    console.error(`todoom.mjs ne contient plus les paquets attendus.\n  en plus : ${added.join(", ") || "aucun"}\n  en moins : ${gone.join(", ") || "aucun"}\nVérifie qu'ils doivent y être, puis mets à jour EXPECTED dans scripts/checkBundle.mjs.`);
    process.exit(1);
  }
  console.log(`todoom.mjs : ${sbom.components.map((c) => `${c.name}@${c.version}`).join(", ")}`);
}
