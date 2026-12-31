import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { openSnapshot } from "../src/lib/snapshots";
import { readSnapshotFile, removeSnapshotFile, snapshotFile, snapshotFiles, writeSnapshotFile } from "./snapshotFiles";

const dir = mkdtempSync(join(tmpdir(), "todoom-snapshots-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const text = JSON.stringify({ version: 1, createdAt: "2026-12-31T10:00:00.000Z", host: "PC", files: { "boards/b1/board.json": JSON.stringify({ name: "é".repeat(5000) }) } });

describe("a snapshot's file (TOD-319)", () => {
  it("is packed, and an old plain one is still read", () => {
    writeSnapshotFile(dir, "2026-12-31", text);
    writeFileSync(join(dir, "2026-12-16.json"), text);
    writeFileSync(join(dir, "notes.txt"), "");
    expect(snapshotFiles(dir).map((s) => s.name)).toEqual(["2026-12-31", "2026-12-16"]);
    expect(statSync(snapshotFile(dir, "2026-12-31")!).size * 3).toBeLessThan(Buffer.byteLength(text));
    for (const name of ["2026-12-31", "2026-12-16"]) {
      const read = readSnapshotFile(snapshotFile(dir, name)!, 1_000_000)!;
      expect(read).toBe(text);
      expect(openSnapshot(read).entries).toHaveLength(1);
    }
  });

  it("is refused past the limit, even when small on the disk, and when damaged", () => {
    const packed = snapshotFile(dir, "2026-12-31")!;
    expect(readSnapshotFile(packed, Buffer.byteLength(text))).toBe(text);
    expect(readSnapshotFile(packed, Buffer.byteLength(text) - 1)).toBeNull();
    expect(readSnapshotFile(snapshotFile(dir, "2026-12-16")!, 10)).toBeNull();
    writeFileSync(join(dir, "bad.json.gz"), "not gzip");
    writeFileSync(join(dir, "cut.json.gz"), gzipSync(text).subarray(0, 60));
    for (const name of ["bad", "cut"]) expect(() => openSnapshot(readSnapshotFile(snapshotFile(dir, name)!, 1_000_000)!)).toThrow();
  });

  it("is one, whichever form it is in, and goes in both", () => {
    writeFileSync(join(dir, "2026-12-31.json"), text);
    expect(snapshotFiles(dir).filter((s) => s.name === "2026-12-31")).toEqual([{ name: "2026-12-31", size: statSync(join(dir, "2026-12-31.json.gz")).size }]);
    removeSnapshotFile(dir, "2026-12-31");
    expect(snapshotFile(dir, "2026-12-31")).toBeNull();
    expect(existsSync(join(dir, "2026-12-31.json"))).toBe(false);
    expect(snapshotFiles(join(dir, "none"))).toEqual([]);
  });
});
