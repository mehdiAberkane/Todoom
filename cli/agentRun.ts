// The command run by an agent rather than typed by the user (TOD-231): it gets the
// guards of the MCP server (cli/mcp.ts), since an agent allowed to run `todoom`
// could otherwise do from a terminal what the server refuses it.

/** The wait before an agent may delete for good what was archived or put in the trash (TOD-150). */
export const AGENT_DELETE_DELAY_MS = 24 * 3_600_000;

export interface RunContext {
  /** Whether the command was started from a terminal (stdin is one). */
  tty: boolean;
  /** TODOOM_AGENT, set by an agent to sign its changes. */
  agent?: string;
  /** --as, the name a change is signed with. */
  as?: string;
  /** --by-hand: the user says they typed it themselves. */
  byHand?: boolean;
}

/**
 * Whether an agent runs the command: no terminal, or signed as an agent. Only
 * --by-hand, given by the user, says otherwise; an agent must never pass it.
 */
export function runByAgent({ tty, agent, as, byHand }: RunContext): boolean {
  if (byHand) return false;
  return !tty || !!agent?.trim() || as !== undefined;
}
