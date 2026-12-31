// Cards approved for the Python agent on this computer (TOD-261). Everything the agent
// reads (a card, the board's context) can be written by whoever writes the shared folder;
// the only barrier such a writer can't forge is a file of this computer, out of Drive:
// agent-approvals.json, next to this computer's settings. A card is approved by the
// fingerprint of all the agent gives to Claude: its title, description, checklist and
// comments, and its board's context. Change one of them and it must be approved again.
// The app, the todoom command and the Python agent (todoom_agent.py, approval_fingerprint)
// compute the same fingerprint: agentApproval.cases.json holds them to it.
import type { Card, CardComment } from "../types";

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

/** The text that is fingerprinted first: three fields, separated by a NUL no field holds. */
export const approvalText = (title: string, description: string | null | undefined, context: string | null | undefined) =>
  `${title}\u0000${description ?? ""}\u0000${context ?? ""}`;

/** The name the Python agent signs its comments with (AUTHOR in todoom_agent.py). */
const AGENT = "todoom-agent";

/**
 * The comments to approve: all but those signed by the Python agent (TOD-308), so that its
 * report of a failure doesn't ask for a new approval. Anyone can sign as it: the agent only
 * gives Claude those it knows it wrote, by a file of its own computer.
 */
export const commentsToApprove = (comments: readonly CardComment[]) => comments.filter((c) => c.author.agent !== AGENT);

/** The checklist and a comment, as the agent gives them to Claude (run_claude). */
export const checklistText = (card: Pick<Card, "checklist">) => (card.checklist ?? []).map((i) => `- [${i.done ? "x" : " "}] ${i.text}`).join("\n");
export const commentText = (c: CardComment) => `Commentaire (${c.author.host}, ${c.createdAt.slice(0, 16)}) :\n${c.text}`;

/** SHA-256 in hex: Web Crypto, in the app as in Node. */
async function sha256(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The fingerprint of approvalText; with a checklist or comments, that of this one and of
 * theirs, one per line. A card with neither keeps the approval it had before TOD-308.
 */
export async function approvalFingerprint(card: Pick<Card, "title" | "description" | "checklist">, comments: readonly CardComment[], context: string | null | undefined): Promise<string> {
  const base = await sha256(approvalText(card.title, card.description, context));
  const checklist = checklistText(card);
  // Whatever order they were read in; a copy made by Drive is the same comment.
  const said = [...new Set(await Promise.all(commentsToApprove(comments).map((c) => sha256(commentText(c)))))].sort();
  return checklist || said.length ? sha256([base, await sha256(checklist), ...said].join("\n")) : base;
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
