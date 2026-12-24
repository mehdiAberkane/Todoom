import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { closest, OPTIONS, refuseUnknown, refuseUnused, USED } from "./options";

const source = readFileSync(new URL("./todoom.ts", import.meta.url), "utf8");

describe("options a command doesn't use (TOD-282)", () => {
  it("are refused, with the one that was meant", () => {
    expect(() => refuseUnused("claim", ["TOD-1"], ["column"])).toThrow(/« claim » : --column \(tu voulais dire --move \?\).*accepte --move, --conversation, --force/);
    expect(() => refuseUnused("update", ["TOD-1"], ["title", "column"])).toThrow(/--column \(la colonne se change avec todoom move/);
    expect(() => refuseUnused("show", ["TOD-1"], ["save"])).toThrow(/--save\. Cette commande n'a pas d'option à elle/);
  });

  it("follow the action, not only the command", () => {
    expect(() => refuseUnused("comment", ["delete", "TOD-1", "x"], ["force"])).not.toThrow();
    expect(() => refuseUnused("comment", ["TOD-1", "texte"], ["force"])).toThrow(/« comment »/);
    expect(() => refuseUnused("board", ["trash", "Todoom"], ["name"])).toThrow(/« board trash »/);
    // A board that is called « trash ».
    expect(() => refuseUnused("board", ["trash"], ["name"])).not.toThrow();
  });

  it("leave the common ones and an unknown command alone", () => {
    expect(() => refuseUnused("show", ["TOD-1"], ["dir", "as", "by-hand"])).not.toThrow();
    expect(() => refuseUnused("nope", [], ["column"])).not.toThrow();
  });
});

describe("options no command has", () => {
  it("are refused by name", () => {
    expect(() => refuseUnknown(["create", "Todoom", "Titre", "--labels", "Bug"])).toThrow(/« create » : --labels \(tu voulais dire --label \?\)/);
    expect(() => refuseUnknown(["claim", "TOD-1", "--foo", "--bar=1"])).toThrow(/Options inconnues pour « claim » : --foo, --bar\./);
    expect(() => refuseUnknown(["--foo"])).toThrow(/Option inconnue : --foo\. Voir/);
  });

  it("say how to give a text that starts with a dash", () => {
    expect(() => refuseUnknown(["comment", "TOD-1", "- fait"])).toThrow(/après « -- »/);
    expect(() => refuseUnknown(["comment", "TOD-1", "--", "- fait"])).not.toThrow();
    expect(() => refuseUnknown(["comment", "TOD-1", "-"])).not.toThrow();
  });

  it("are not looked for in the value of an option", () => {
    expect(() => refuseUnknown(["update", "TOD-1", "--description=--foo"])).not.toThrow();
  });
});

describe("the closest option", () => {
  it("is given only when it is close", () => {
    expect(closest("prioriy", USED.create)).toBe("priority");
    expect(closest("desc", USED.create)).toBe("description");
    expect(closest("create_labels", USED.create)).toBe("create-labels");
    expect(closest("zzz", USED.create)).toBeUndefined();
    expect(closest("no", USED.board)).toBeUndefined();
  });
});

describe("the lists of options", () => {
  // Every option the code of a command reads is accepted by it: a new one can't be forgotten here.
  const body = source.slice(source.indexOf("  switch (command) {"));
  const blocks = body.split(/^(?= {4}case ")/m).filter((b) => b.startsWith("    case "));
  const read = new Map<string, Set<string>>();
  let names: string[] = [];
  for (const block of blocks) {
    names.push(/^ {4}case "([^"]+)"/.exec(block)![1]);
    if (block.trim().split("\n").length === 1) continue; // `case "label":` just above another one
    const used = [...block.matchAll(/\bo(?:\.([a-z]+)|\["([a-z-]+)"\])/g)].map((m) => m[1] ?? m[2]);
    for (const n of names) read.set(n, new Set(used));
    names = [];
  }

  it("cover every command", () => {
    expect(read.size).toBeGreaterThan(50);
    expect([...read.keys()].filter((c) => !Object.hasOwn(USED, c))).toEqual([]);
    expect([...new Set(Object.keys(USED).map((f) => f.split(" ")[0]))].filter((c) => !read.has(c))).toEqual([]);
  });

  it("are what the code of each command reads", () => {
    for (const [command, used] of read) {
      const listed = Object.entries(USED).flatMap(([form, list]) => (form.split(" ")[0] === command ? list : []));
      const common = ["dir", "as", "by-hand"];
      expect([command, [...new Set(listed)].sort()]).toEqual([command, [...used].filter((u) => !common.includes(u)).sort()]);
    }
  });

  it("leave no option without a command", () => {
    const all = new Set<string>([...Object.values(USED).flat(), "dir", "as", "by-hand", "help", "version"]);
    expect(Object.keys(OPTIONS).filter((o) => !all.has(o))).toEqual([]);
  });
});
