// The npm packages a build really puts in its files (TOD-209). Bundled, they leave no
// node_modules nor lock file behind, so a scanner of the Docker image can't see them:
// this writes them, with their versions, as a small CycloneDX SBOM next to the build,
// which the release adds to the image's SBOM.
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The package a module id comes from, with the folder it is installed in; null outside node_modules. */
export function packageOf(id) {
  const path = id.replaceAll("\\", "/").split("?")[0];
  const at = path.lastIndexOf("/node_modules/");
  if (at < 0) return null;
  const parts = path.slice(at + "/node_modules/".length).split("/");
  const name = parts[0].startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0];
  return { name, dir: path.slice(0, at + "/node_modules/".length) + name };
}

/** A CycloneDX document listing these packages, sorted by name. */
export function cycloneDx(packages, of) {
  const components = [...packages]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ name, version }) => ({ type: "library", name, version, purl: `pkg:npm/${name.startsWith("@") ? `%40${name.slice(1)}` : name}@${version}` }));
  return { bomFormat: "CycloneDX", specVersion: "1.5", version: 1, metadata: { component: { type: "application", name: of } }, components };
}

/** Vite plugin: writes `fileName` next to the build, listing the packages its chunks hold. */
export function bundledPackages(fileName, of) {
  return {
    name: "todoom-bundled-packages",
    generateBundle(_options, bundle) {
      const found = new Map();
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        for (const id of Object.keys(chunk.modules)) {
          const pkg = packageOf(id);
          if (!pkg || found.has(pkg.name)) continue;
          const { version } = JSON.parse(readFileSync(join(pkg.dir, "package.json"), "utf8"));
          found.set(pkg.name, { name: pkg.name, version });
        }
      }
      this.emitFile({ type: "asset", fileName, source: `${JSON.stringify(cycloneDx(found.values(), of), null, 2)}\n` });
    },
  };
}
