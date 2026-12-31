// `todoom serve` sends the reminders and due dates by ntfy (TOD-264): to a topic the phone's
// ntfy app follows, even when no computer is open. Set on the server only (TODOOM_NTFY,
// TODOOM_NTFY_TOKEN), never in the shared folder: a writer of the folder can't send the
// cards' titles elsewhere. What was sent is kept in the server's state folder.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Notice } from "../src/lib/notify";
import { pushesFor, readMemory, type PushMemory } from "../src/lib/serverReminders";
import { setLang } from "../src/lib/i18n";
import { identity, Store } from "./store";

export interface NtfyTarget {
  /** The ntfy server, without the topic: https://ntfy.sh */
  server: string;
  topic: string;
  token?: string;
}

/** TODOOM_NTFY: the topic's address, https://ntfy.sh/my-topic (http only to this machine). Throws when it isn't one. */
export function ntfyTarget(value: string | undefined, token?: string): NtfyTarget | null {
  if (!value?.trim()) return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("TODOOM_NTFY : une adresse comme https://ntfy.sh/mon-sujet");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const topic = url.pathname.replace(/^\/+|\/+$/g, "");
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && local)) || url.username || url.password || url.search || !/^[A-Za-z0-9_-]{1,64}$/.test(topic))
    throw new Error("TODOOM_NTFY : une adresse https avec un seul nom de sujet (lettres, chiffres, - et _), comme https://ntfy.sh/mon-sujet ; le jeton va dans TODOOM_NTFY_TOKEN");
  return { server: url.origin, topic, ...(token?.trim() ? { token: token.trim() } : {}) };
}

/**
 * Said in the server's journal at its start (`docker logs`). Without a token the topic's name is
 * the only secret, and a journal gets shared: only its first two letters (TOD-314).
 */
export const ntfyStarted = (target: NtfyTarget): string => `Rappels et échéances envoyés par ntfy (${target.server}, sujet ${target.topic.length > 4 ? target.topic.slice(0, 2) : ""}…).`;

/** The message ntfy publishes (JSON publishing: accents and emoji as they are). */
export function ntfyMessage(target: NtfyTarget, notice: Notice) {
  return {
    topic: target.topic,
    title: notice.title,
    message: notice.body,
    tags: [notice.tone === "remind" ? "alarm_clock" : "date"],
    priority: notice.tone === "remind" ? 4 : 3,
  };
}

export async function sendNtfy(target: NtfyTarget, notice: Notice, send: typeof fetch = fetch): Promise<void> {
  const res = await send(target.server, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}) },
    body: JSON.stringify(ntfyMessage(target, notice)),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`ntfy a répondu ${res.status}`);
}

const memoryFile = (stateDir: string) => join(stateDir, "ntfy-sent.json");

function loadMemory(stateDir: string): PushMemory | null {
  try {
    return readMemory(JSON.parse(readFileSync(memoryFile(stateDir), "utf8")));
  } catch {
    return null;
  }
}

function saveMemory(stateDir: string, memory: PushMemory) {
  const path = memoryFile(stateDir);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, JSON.stringify(memory));
  renameSync(`${path}.tmp`, path);
}

/**
 * One look at the folder: sends what rang since the last one. A notice not sent (ntfy
 * unreachable) is tried again at the next look: the memory is only kept once all went.
 */
export async function ntfyTurn(dataDir: string, stateDir: string, target: NtfyTarget, now = new Date(), send: typeof fetch = fetch): Promise<number> {
  const store = new Store(dataDir, identity("cli"));
  setLang(store.language());
  const boards = store.boards();
  const data = { boards, cards: Object.fromEntries(boards.map((b) => [b.id, store.cards(b)])) };
  const { notices, memory } = pushesFor(data, now, loadMemory(stateDir));
  for (const notice of notices) await sendNtfy(target, notice, send);
  saveMemory(stateDir, memory);
  return notices.length;
}

/** Looks every minute while the server runs; returns what stops it. */
export function startNtfy(dataDir: string, stateDir: string, target: NtfyTarget): () => void {
  let said = "";
  let running = false;
  const turn = async () => {
    // A slow ntfy: the next minute waits for this look to end.
    if (running) return;
    running = true;
    try {
      await ntfyTurn(dataDir, stateDir, target);
      said = "";
    } catch (e) {
      // Said once until it works again, not every minute.
      const message = (e as Error).message;
      if (message !== said) console.error(`Rappels ntfy : ${message}`);
      said = message;
    } finally {
      running = false;
    }
  };
  void turn();
  const timer = setInterval(() => void turn(), 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
