// The lock around the writes of the command and the MCP server (TOD-152).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireLock, LockBusy, lockPath, LockUnwritable } from "./lock";

let dir: string;
let path: string;
const old = (ms: number) => new Date(Date.now() - ms);
const lockOf = (pid: number, at = new Date()) => {
  writeFileSync(path, JSON.stringify({ pid, at: at.toISOString(), token: "theirs" }));
  utimesSync(path, old(60 * 60_000), old(60 * 60_000));
};
const take = (waitMs = 50) => acquireLock("data", { dir, waitMs });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todoom-lock-"));
  path = lockPath("data", dir);
  mkdirSync(dirname(path), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the write lock", () => {
  it("is never taken from a process still running, however old", () => {
    lockOf(process.pid);
    expect(() => take()).toThrow(LockBusy);
    expect(readFileSync(path, "utf8")).toContain("theirs");
  });

  it("is taken from a process that is gone, or from before the computer started", () => {
    lockOf(999999);
    take()();
    lockOf(process.pid, new Date(0));
    take()();
    expect(existsSync(path)).toBe(false);
  });

  it("is only removed by the one who holds it", () => {
    const release = take();
    // Taken over meanwhile: the first writer finishing leaves the second one's lock.
    lockOf(process.pid);
    release();
    expect(readFileSync(path, "utf8")).toContain("theirs");
  });

  it.each(["EACCES", "EPERM", "EROFS"])("says at once that the folder can't be written (%s)", (code) => {
    const open = () => {
      throw Object.assign(new Error(code), { code });
    };
    const started = Date.now();
    expect(() => acquireLock("data", { dir, open })).toThrow(LockUnwritable);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
