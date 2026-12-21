import { describe, expect, it } from "vitest";
import cases from "./allowed.cases.json";
import { allowed, isRestorable } from "./dataPaths";

// The same cases as the app's (src-tauri/src/paths.rs): what the interface, the server and
// the command may write, remove, or put back from a snapshot (TOD-257).
describe("the paths of the data folder that may be written or removed", () => {
  it.each(cases)("$path: $may", ({ path, may }) => {
    const found = [allowed(path, "write") && "write", allowed(path, "remove") && "remove", isRestorable(path) && "restore"].filter(Boolean);
    expect(found).toEqual(may);
  });
});
