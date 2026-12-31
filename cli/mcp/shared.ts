// What the tools of the MCP server share: how they answer, and what they say of themselves.

import { TodoomError } from "../store";

export const NAMES =
  "Boards, columns and labels are given by name (case and accents ignored; a unique start of the name is enough). " +
  "A card is given by its short id (e.g. SOL-42) or its id.";

export type Result = { content: { type: "text"; text: string }[]; isError?: boolean };

/** Runs an operation and returns its JSON, or the error as a tool error the model can read. */
export function run(op: () => unknown): Result {
  try {
    return { content: [{ type: "text", text: JSON.stringify(op(), null, 2) }] };
  } catch (e) {
    const message = e instanceof TodoomError ? e.message : String(e);
    return { content: [{ type: "text", text: message }], isError: true };
  }
}

export const readOnly = { readOnlyHint: true, openWorldHint: false };
export const writes = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
// Replaces what was there (the board's context): not undone by writing again.
export const replaces = { ...writes, destructiveHint: true };
