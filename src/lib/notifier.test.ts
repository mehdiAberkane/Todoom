import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings, Board, Card } from "../types";
import { mergeSettings } from "./localSettings";
import { notifyChanges, notifyDriveStopped, ringReminders } from "./notifier";
import type { Data } from "./store";
import { toISODate } from "./utils";

// The browser's notifications stand for the popup: the same choices come before both.
const shown: string[] = [];
const kept = new Map<string, string>();
const SHARED: AppSettings = { background: null, backgroundDim: 0, language: null, updatedAt: "" };
const board = { id: "b", key: "TOD", name: "Todoom", columns: [{ id: "todo", name: "À faire", order: 0 }, { id: "review", name: "A verifier", order: 1 }], labels: [] } as unknown as Board;
const card = (more: Partial<Card>) => ({ id: "c", boardId: "b", number: 1, title: "Carte", columnId: "todo", order: 0, labels: [], due: null, archivedAt: null, ...more }) as unknown as Card;
const data = (c: Card) => ({ boards: [board], cards: { b: [c] }, settings: SHARED }) as unknown as Data;
const later = () => new Promise((done) => setTimeout(done, 0));

beforeEach(() => {
  shown.length = 0;
  kept.clear();
  class Fake {
    static permission = "granted";
    constructor(title: string) {
      shown.push(title);
    }
  }
  vi.stubGlobal("Notification", Fake);
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
});
afterEach(() => vi.unstubAllGlobals());

describe("notifications turned off (TOD-299)", () => {
  const moved = async (here: AppSettings) => {
    notifyChanges(data(card({})), data(card({ columnId: "review", due: toISODate(new Date()) })), true, here);
    await later();
    return shown.length;
  };

  it("on this computer only: the shared settings, still on, don't count", async () => {
    expect(await moved(mergeSettings(SHARED, { notifications: { enabled: false } }))).toBe(0);
    expect(await moved(mergeSettings(SHARED, {}))).toBe(2);
  });

  it("for the cards only", async () => {
    expect(await moved({ ...SHARED, notifications: { cards: false } })).toBe(0);
  });

  it("for Google Drive too (TOD-300), which only the switch of all of them cuts", async () => {
    notifyDriveStopped({ ...SHARED, notifications: { enabled: false } });
    await later();
    expect(shown).toEqual([]);
    notifyDriveStopped({ ...SHARED, notifications: { cards: false } });
    await later();
    expect(shown).toHaveLength(1);
  });

  it("notes the reminders that ring meanwhile, so they don't all come once turned on again", async () => {
    const now = new Date(2026, 11, 29, 10, 0);
    const ring = async (remindAt: string, here: AppSettings) => {
      ringReminders(data(card({ remindAt })), here, now);
      await later();
      return shown.length;
    };
    expect(await ring("2026-12-29T09:00", { ...SHARED, notifications: { enabled: false } })).toBe(0);
    expect(await ring("2026-12-29T09:00", SHARED)).toBe(0);
    expect(await ring("2026-12-29T09:30", SHARED)).toBe(1);
  });
});
