import { describe, expect, it } from "vitest";
import { oneAtATime } from "./oneAtATime";

/** A folder read slowly: each read sees what was there when it started, and ends when told. */
function folder() {
  const state = { onDisk: 1, shown: 0, reads: 0 };
  const ends: ((error?: Error) => void)[] = [];
  const read = () => {
    const seen = state.onDisk;
    state.reads++;
    return new Promise<number>((done, fail) => ends.push((error) => (error ? fail(error) : done((state.shown = seen)))));
  };
  return { state, ends, reload: oneAtATime(read) };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("reading the folder once at a time (TOD-190)", () => {
  it("never shows an older state after a newer one, and misses no change", async () => {
    const { state, ends, reload } = folder();
    const a = reload();
    state.onDisk = 2;
    const b = reload();
    expect(state.reads).toBe(1); // B waits: it can't end before A
    ends[0]();
    expect(await a).toBe(1);
    await settle();
    ends[1]();
    expect(await b).toBe(2);
    expect(state.shown).toBe(2);
  });

  it("reads once more for all who asked meanwhile, and again for those who ask after", async () => {
    const { state, ends, reload } = folder();
    void reload();
    const waiting = [reload(), reload(), reload()];
    ends[0]();
    await settle();
    expect(state.reads).toBe(2);
    state.onDisk = 3;
    const later = reload();
    ends[1]();
    expect(await Promise.all(waiting)).toEqual([1, 1, 1]);
    await settle();
    ends[2]();
    expect(await later).toBe(3);
    expect(state.reads).toBe(3);
  });

  it("goes on after a read that failed", async () => {
    const { ends, reload } = folder();
    const a = reload();
    const b = reload();
    ends[0](new Error("Drive"));
    await expect(a).rejects.toThrow("Drive");
    await settle();
    ends[1]();
    expect(await b).toBe(1);
  });
});
