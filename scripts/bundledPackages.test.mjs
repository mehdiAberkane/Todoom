import { describe, expect, it } from "vitest";
import { cycloneDx, packageOf } from "./bundledPackages.mjs";
import { compare } from "./checkBundle.mjs";
import { mergeSbom } from "./mergeSbom.mjs";

describe("the packages a build bundles (TOD-209)", () => {
  it("finds the package of a module, scoped or not, on Windows too", () => {
    expect(packageOf("C:\\x\\node_modules\\ajv\\dist\\core.js")).toEqual({ name: "ajv", dir: "C:/x/node_modules/ajv" });
    expect(packageOf("/app/node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js")).toMatchObject({ name: "@modelcontextprotocol/sdk" });
    expect(packageOf("/app/node_modules/a/node_modules/b/index.js?commonjs-exports")).toEqual({ name: "b", dir: "/app/node_modules/a/node_modules/b" });
    expect(packageOf("/app/cli/todoom.ts")).toBeNull();
  });

  it("writes them as CycloneDX components with a package URL", () => {
    const doc = cycloneDx([{ name: "zod", version: "4.0.0" }, { name: "@modelcontextprotocol/sdk", version: "1.0.0" }], "todoom-cli");
    expect(doc).toMatchObject({ bomFormat: "CycloneDX", metadata: { component: { name: "todoom-cli" } } });
    expect(doc.components).toEqual([
      { type: "library", name: "@modelcontextprotocol/sdk", version: "1.0.0", purl: "pkg:npm/%40modelcontextprotocol/sdk@1.0.0" },
      { type: "library", name: "zod", version: "4.0.0", purl: "pkg:npm/zod@4.0.0" },
    ]);
  });

  it("tells a package added to todoom.mjs, or gone from it", () => {
    expect(compare(["ajv", "express"], ["ajv", "zod"])).toEqual({ added: ["express"], gone: ["zod"] });
  });
});

describe("the image's SBOM (TOD-209)", () => {
  it("gets the bundled packages after Syft's, once each, and keeps Syft's as they are", () => {
    const os = { type: "operating-system", name: "alpine" };
    const image = { bomFormat: "CycloneDX", components: [os, { name: "ajv", version: "8.20.0", purl: "pkg:npm/ajv@8.20.0", properties: [1] }] };
    const cli = { components: [{ name: "ajv", purl: "pkg:npm/ajv@8.20.0" }, { name: "zod", purl: "pkg:npm/zod@4.6.7" }] };
    const web = { components: [{ name: "zod", purl: "pkg:npm/zod@4.6.7" }, { name: "react", purl: "pkg:npm/react@19.3.1" }] };
    const merged = mergeSbom(image, cli, web);
    expect(merged.bomFormat).toBe("CycloneDX");
    expect(merged.components.map((c) => c.name)).toEqual(["alpine", "ajv", "zod", "react"]);
    expect(merged.components[1].properties).toEqual([1]);
  });
});
