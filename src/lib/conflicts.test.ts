// Google Drive conflict copies (TOD-151), as the app reads them: the same files as cli/conflicts.test.ts.
import { describe, expect, it } from "vitest";
import { isConflictCopy } from "./conflicts";
import { files } from "./conflicts.fixtures";
import { parse } from "./store";

const read = () => parse(Object.entries(files).map(([path, content]) => ({ path, content })));

describe("conflict copies (TOD-151)", () => {
  it("give the card updated last, like the command", () => {
    const data = read();
    expect(data.cards.a.map((c) => c.title)).toEqual(["La plus récente"]);
    expect(data.cards.b).toEqual([]);
  });

  it("list the files that are not that card among the ignored ones, and the copy to put away", () => {
    const data = read();
    expect(data.issues.map((i) => i.path).sort()).toEqual(["boards/a/cards/nimporte.json", "boards/b/cards/c1.json"]);
    expect(data.conflicts).toEqual([{ main: "boards/a/cards/c1.json", content: files["boards/a/cards/c1 (1).json"], copies: ["boards/a/cards/c1 (1).json"] }]);
    expect(isConflictCopy("boards/a/cards/c1 (1).json")).toBe(true);
    for (const no of ["boards/a/cards/c1.json", "boards/a/board (1).json", "boards/a/cards/../c1 (1).json", "boards/a/cards/c 1 (1).json"]) expect(isConflictCopy(no), no).toBe(false);
  });
});
