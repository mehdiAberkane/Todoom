// Cards approved for the Python agent on this computer (TOD-261). Everything the agent
// reads (a card, the board's context) can be written by whoever writes the shared folder;
// the only barrier such a writer can't forge is a file of this computer, out of Drive:
// agent-approvals.json, next to this computer's settings. A card is approved by the
// fingerprint of its title, its description and its board's context: change one of them
// and it must be approved again. The app, the todoom command and the Python agent
// (todoom_agent.py, approval_fingerprint) compute the same fingerprint.

export interface Approval {
  fingerprint: string;
  /** When it was approved, ISO. */
  at: string;
  /** TOD-12, to read the file. */
  ref?: string;
}

export interface Approvals {
  version: 1;
  cards: Record<string, Approval>;
}

export type ApprovalState = "approved" | "changed" | "none";

/** The most cards kept: the oldest approvals go first. */
export const MAX_APPROVALS = 2000;

const HEX = /^[0-9a-f]{64}$/;

/** The text that is fingerprinted: the three fields, separated by a NUL no field holds. */
export const approvalText = (title: string, description: string | null | undefined, context: string | null | undefined) =>
  `${title}\u0000${description ?? ""}\u0000${context ?? ""}`;

/** SHA-256 of approvalText, in hex: Web Crypto, in the app as in Node. */
export async function approvalFingerprint(title: string, description: string | null | undefined, context: string | null | undefined): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(approvalText(title, description, context)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The file read: what isn't an approval is left out; an unreadable file approves nothing. */
export function parseApprovals(text: string | null): Approvals {
  let raw: unknown;
  try {
    raw = text === null ? null : JSON.parse(text);
  } catch {
    raw = null;
  }
  const cards = (raw as { cards?: unknown } | null)?.cards;
  const out: Approvals = { version: 1, cards: {} };
  if (typeof cards !== "object" || cards === null || Array.isArray(cards)) return out;
  for (const [id, a] of Object.entries(cards as Record<string, Partial<Approval>>)) {
    if (/^[A-Za-z0-9_-]{1,128}$/.test(id) && typeof a?.fingerprint === "string" && HEX.test(a.fingerprint) && typeof a.at === "string")
      out.cards[id] = { fingerprint: a.fingerprint, at: a.at, ...(typeof a.ref === "string" ? { ref: a.ref } : {}) };
  }
  return out;
}

/** The file with this card approved as it is now; the oldest approvals go past MAX_APPROVALS. */
export function approve(file: Approvals, cardId: string, fingerprint: string, at: string, ref?: string): Approvals {
  const cards = { ...file.cards, [cardId]: { fingerprint, at, ...(ref ? { ref } : {}) } };
  const ids = Object.keys(cards);
  if (ids.length > MAX_APPROVALS) {
    const oldest = ids.sort((a, b) => cards[a].at.localeCompare(cards[b].at)).slice(0, ids.length - MAX_APPROVALS);
    for (const id of oldest) delete cards[id];
  }
  return { version: 1, cards };
}

/** The file without this card's approval. */
export function revoke(file: Approvals, cardId: string): Approvals {
  return { version: 1, cards: Object.fromEntries(Object.entries(file.cards).filter(([id]) => id !== cardId)) };
}

/** Approved as it is, approved but changed since, or never approved here. */
export function approvalState(file: Approvals, cardId: string, fingerprint: string): ApprovalState {
  const a = file.cards[cardId];
  return !a ? "none" : a.fingerprint === fingerprint ? "approved" : "changed";
}
