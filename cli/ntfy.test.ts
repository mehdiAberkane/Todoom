import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ntfyMessage, ntfyStarted, ntfyTarget, ntfyTurn, publicUrl } from "./ntfy";

const at = "2026-01-01T00:00:00.000Z";
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todoom-ntfy-"));
  mkdirSync(join(dir, "data", "boards", "b", "cards"), { recursive: true });
  const columns = [{ id: "todo", name: "À faire" }];
  writeFileSync(join(dir, "data", "boards", "b", "board.json"), JSON.stringify({ id: "b", name: "Todoom", key: "TOD", columns, labels: [], createdAt: at, updatedAt: at }));
  const card = { id: "c1", number: 1, boardId: "b", columnId: "todo", order: 0, title: "Appeler", description: "", labels: [], priority: null, due: null, checklist: [], links: [], branch: null, mergeRequest: null, claimedBy: null, archivedAt: null, createdAt: at, updatedAt: at, remindAt: "2026-12-21T10:00" };
  writeFileSync(join(dir, "data", "boards", "b", "cards", "c1.json"), JSON.stringify(card));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("ntfy from todoom serve (TOD-264)", () => {
  it("takes only an https topic address, the token apart", () => {
    expect(ntfyTarget(undefined)).toBeNull();
    expect(ntfyTarget("https://ntfy.sh/mon-sujet", " tk_x ")).toEqual({ server: "https://ntfy.sh", topic: "mon-sujet", token: "tk_x" });
    expect(ntfyTarget("http://localhost:8090/t")).toEqual({ server: "http://localhost:8090", topic: "t" });
    for (const wrong of ["ntfy.sh/x", "http://ntfy.sh/x", "https://ntfy.sh/", "https://ntfy.sh/a/b", "https://u:p@ntfy.sh/x", "https://ntfy.sh/x?auth=y"]) expect(() => ntfyTarget(wrong), wrong).toThrow(/TODOOM_NTFY/);
  });

  it("never writes the whole topic in the journal: its name is its password (TOD-314)", () => {
    expect(ntfyStarted({ server: "https://ntfy.sh", topic: "mon-sujet-secret" })).toBe("Rappels, échéances et cartes à relire envoyés par ntfy (https://ntfy.sh, sujet mo…).");
    expect(ntfyStarted({ server: "https://ntfy.sh", topic: "abcd" })).not.toContain("ab");
  });

  it("sends a reminder that rang once, and again if ntfy failed", async () => {
    const target = { server: "https://ntfy.example", topic: "t", token: "tk" };
    const sent: { url: string; init: RequestInit }[] = [];
    let status = 200;
    const send = (async (url: string, init: RequestInit) => (sent.push({ url, init }), new Response("", { status }))) as unknown as typeof fetch;
    const state = join(dir, "state");
    // First start, before the reminder: nothing yet, memory written.
    expect(await ntfyTurn(join(dir, "data"), state, target, new Date("2026-12-21T09:00:00"), send)).toBe(0);
    status = 500;
    await expect(ntfyTurn(join(dir, "data"), state, target, new Date("2026-12-21T10:01:00"), send)).rejects.toThrow(/500/);
    status = 200;
    expect(await ntfyTurn(join(dir, "data"), state, target, new Date("2026-12-21T10:02:00"), send)).toBe(1);
    expect(await ntfyTurn(join(dir, "data"), state, target, new Date("2026-12-21T10:03:00"), send)).toBe(0);
    expect(sent).toHaveLength(2);
    expect(sent[1].url).toBe("https://ntfy.example");
    expect(sent[1].init.headers).toMatchObject({ Authorization: "Bearer tk" });
    expect(JSON.parse(String(sent[1].init.body))).toMatchObject({ topic: "t", message: "TOD-1 · Appeler\nTodoom", tags: ["alarm_clock"], priority: 4 });
    expect(JSON.parse(readFileSync(join(state, "ntfy-sent.json"), "utf8")).rung).toEqual(["c1@2026-12-21T10:00"]);
  });

  it("opens the card when the interface's address is known (TOD-333)", () => {
    expect(publicUrl(" https://todoom.example ")).toBe("https://todoom.example/");
    expect(publicUrl("http://192.168.1.4:8080/todoom/")).toBe("http://192.168.1.4:8080/todoom/");
    expect(publicUrl("")).toBeUndefined();
    for (const wrong of ["todoom.example", "ftp://x.fr", "https://u:secret@x.fr", "https://x.fr/?token=y", "javascript:alert(1)"]) expect(() => publicUrl(wrong), wrong).toThrow(/TODOOM_URL/);
    const notice = { tone: "arrived", title: "T", body: "B", card: { boardId: "b", cardId: "c1" } } as const;
    const target = { server: "https://ntfy.example", topic: "t" };
    expect(ntfyMessage(target, notice)).toEqual({ topic: "t", title: "T", message: "B", tags: ["eyes"], priority: 3 });
    expect(ntfyMessage({ ...target, open: "https://todoom.example/" }, notice)).toMatchObject({ click: "https://todoom.example/#card=c1" });
    expect(ntfyMessage({ ...target, open: "https://todoom.example/" }, { ...notice, card: undefined })).toMatchObject({ click: "https://todoom.example/" });
  });

  it("cuts a long list short, which ntfy would send as a file", () => {
    const message = ntfyMessage({ server: "s", topic: "t" }, { tone: "arrived", title: "T", body: Array.from({ length: 200 }, (_, i) => `TOD-${i} · Une carte à vérifier`).join("\n") }).message;
    expect(Buffer.byteLength(message)).toBeLessThan(4_096);
    expect(message.endsWith("\n…")).toBe(true);
  });
});
