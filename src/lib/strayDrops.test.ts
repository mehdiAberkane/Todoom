import { describe, expect, it } from "vitest";
import { refuseStrayDrops } from "./strayDrops";

const drag = (type: string, types: string[]) => Object.assign(new Event(type, { cancelable: true }), { dataTransfer: { types, dropEffect: "copy" } });

describe("a file dropped beside a drop area (TOD-245)", () => {
  const target = new EventTarget();
  refuseStrayDrops(target);

  it("doesn't open in the window", () => {
    for (const type of ["dragover", "drop"]) {
      const e = drag(type, ["Files"]);
      target.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(true);
      expect(e.dataTransfer.dropEffect).toBe("none");
    }
  });

  it("leaves a drop area's own files, and text, alone", () => {
    const taken = drag("dragover", ["Files"]);
    taken.preventDefault();
    target.dispatchEvent(taken);
    expect(taken.dataTransfer.dropEffect).toBe("copy");
    const text = drag("drop", ["text/plain"]);
    target.dispatchEvent(text);
    expect(text.defaultPrevented).toBe(false);
  });
});
