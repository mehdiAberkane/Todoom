// The write queue (TOD-240): the changes waiting for the disk, written in order,
// retried when they fail, held while the data folder changes. Out of useTodoom
// (store.ts) so that it is tested without React, with a fake backend.
import type { Backend, TrashTag } from "./backend";
import type { IssueReason } from "./validate";
import { archiveDir } from "./coldStorage";
import { appendOver, mergeSettings, writeOver } from "./writeOver";

export type PendingOp =
  /** `base`: the file this change was made from (see writeOver.ts). */
  | { kind: "write"; content: string; base?: string; append?: boolean }
  /** `after`: files that must be written first (a move to another board); while one waits, so does this. */
  | { kind: "remove"; after?: string[]; trash?: TrashTag }
  /** A card and what follows it moved to its board's archive, or back from it (TOD-122). */
  | { kind: "move"; boardId: string; cardId: string; back: boolean }
  /** A card and what follows it moved to another board, its files as they are on disk (TOD-223). */
  | { kind: "relocate"; from: string; to: string; cardId: string; content: string; expected: string; title: string; boardName: string };

export interface WriteFailure {
  path: string;
  error: string;
}

export const SETTINGS_PATH = "settings.json";
export const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000, 60_000];

export const waits = (op: PendingOp, queue: ReadonlyMap<string, PendingOp>) => op.kind === "remove" && !!op.after?.some((p) => queue.has(p));

/** The queue's key of a card's move to another board: never a file's path either (TOD-223). */
export const relocatePath = (from: string, cardId: string, to: string) => `${archiveDir(from, cardId)}/to-${to}`;

/** The history additions queued for a card on board `to`: moot when its move there is given up (TOD-223). */
export function droppedWithMove(queue: ReadonlyMap<string, PendingOp>, to: string, cardId: string): string[] {
  const prefix = `boards/${to}/history/${cardId}/`;
  return [...queue].filter(([p, o]) => p.startsWith(prefix) && o.kind === "write" && o.append).map(([p]) => p);
}

/** What the queue tells the screen. */
export interface QueueEvents {
  status(status: "saving" | "synced" | "error"): void;
  /** The paths still to write. */
  unsaved(paths: string[]): void;
  /** After each round: what failed, and when it is tried again (null: nothing to retry). */
  failed(failures: WriteFailure[], nextRetry: number | null): void;
  /** A change not written, or written otherwise than asked: told to the user. */
  refused(reason: IssueReason): void;
  /** The folder should be read again (a merge, a refused move), once the queue is through. */
  reload(): void;
  /** A write merged with the disk's version, fields settled: both versions, for the journal (TOD-268). */
  decided?(path: string, name: string, fields: string[], ours: Record<string, unknown>, theirs: Record<string, unknown>): void;
}

/** The name a change is known by in a message: its title, its name, else its path. */
function nameOf(content: string, path: string): string {
  const written = JSON.parse(content) as { title?: unknown; name?: unknown };
  return typeof written.title === "string" ? written.title : typeof written.name === "string" ? written.name : path;
}

export class WriteQueue {
  /** Changes waiting for the disk, by path; only the latest change of a path is kept. */
  readonly ops = new Map<string, PendingOp>();
  private flushing = false;
  private flushAgain = false;
  /** The change being written now. */
  private writing: PendingOp | null = null;
  /** A reload asked while writing: done once the queue is through. */
  private reloadAsked = false;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private attempt = 0;
  /** Set while the data folder is being changed, and once this one is left: nothing is written any more (TOD-180). */
  private held = false;

  constructor(
    public backend: Backend,
    private readonly events: QueueEvents,
    private readonly clock: () => number = Date.now,
  ) {}

  /** A write is in progress: a read now could briefly bring back the old state. */
  get busy(): boolean {
    return this.flushing;
  }

  /** The folder is read again once the writes in progress are through. */
  askReload(): void {
    this.reloadAsked = true;
  }

  /** Queues a change and writes it. */
  enqueue(path: string, op: PendingOp): void {
    if (op.kind === "remove") {
      // Writes inside a removed board are moot.
      for (const p of [...this.ops.keys()]) if (p.startsWith(path + "/")) this.ops.delete(p);
    }
    const waiting = this.ops.get(path);
    if (op.kind === "write" && waiting?.kind === "write") {
      // Still to be written: the disk is where it was. Being written now: the disk will have it.
      op = { ...op, base: waiting === this.writing ? waiting.content : waiting.base };
    }
    this.ops.set(path, op);
    this.events.unsaved([...this.ops.keys()]);
    void this.flush();
  }

  /** Writes the queued changes in order; failed ones stay queued and are retried later. */
  async flush(): Promise<void> {
    if (this.held) return;
    if (this.flushing) {
      this.flushAgain = true;
      return;
    }
    this.flushing = true;
    clearTimeout(this.retryTimer);
    this.events.status("saving");
    const failed: WriteFailure[] = [];
    try {
      for (const [path, op] of [...this.ops]) {
        if (this.held) break;
        // Dropped since the round began (a move given up, its board removed): not written (TOD-240).
        if (!this.ops.has(path)) continue;
        if (waits(op, this.ops)) continue;
        try {
          this.writing = op;
          await this.write(path, op);
          // A newer change of the same path queued meanwhile stays for the next round.
          if (this.ops.get(path) === op) this.ops.delete(path);
        } catch (e) {
          failed.push({ path, error: e instanceof Error ? e.message : String(e) });
        }
      }
    } finally {
      this.writing = null;
      this.flushing = false;
    }
    this.events.unsaved([...this.ops.keys()]);
    if (this.held) {
      this.events.failed(failed, null);
      return;
    }
    if (this.flushAgain) {
      this.flushAgain = false;
      this.events.failed(failed, null);
      return this.flush();
    }
    if (failed.length) {
      const delay = RETRY_DELAYS_MS[Math.min(this.attempt++, RETRY_DELAYS_MS.length - 1)];
      this.retryTimer = setTimeout(() => void this.flush(), delay);
      this.events.failed(failed, this.clock() + delay);
      this.events.status("error");
    } else {
      this.attempt = 0;
      this.events.failed([], null);
      this.events.status("synced");
      if (this.reloadAsked) {
        this.reloadAsked = false;
        this.events.reload();
      }
    }
  }

  private async write(path: string, op: PendingOp): Promise<void> {
    const { backend, events } = this;
    // Merged with what the disk had: read again to show it.
    // A history file is added to as it is on disk, never rewritten from memory (TOD-225).
    if (op.kind === "write" && op.append) await appendOver(backend, path, op.content);
    else if (op.kind === "write") {
      const merged = await writeOver(
        backend,
        path,
        op.content,
        op.base,
        path === SETTINGS_PATH ? mergeSettings : undefined,
        (fields, ours, theirs) => {
          events.refused({ code: "decided", field: `${nameOf(op.content, path)}\u0000${[...new Set(fields.map((f) => f.replace(/\[.*$/, "")))].join(", ")}` });
          events.decided?.(path, nameOf(op.content, path), fields, ours, theirs);
        },
        () => events.refused({ code: "gone", field: nameOf(op.content, path) }),
      );
      this.reloadAsked = merged || this.reloadAsked;
    } else if (op.kind === "remove") await backend.remove(path, op.trash);
    else if (op.kind === "relocate") {
      // Changed meanwhile (an agent, the other computer): it stays where it is, read again.
      if ((await backend.moveCardToBoard(op.from, op.to, op.cardId, op.content, op.expected)) !== null) {
        this.reloadAsked = true;
        events.refused({ code: "move_changed", field: `${op.title}\u0000${op.boardName}` });
        // The move's history event isn't written on a board the card didn't reach.
        for (const p of droppedWithMove(this.ops, op.to, op.cardId)) this.ops.delete(p);
      }
    } else await backend.archiveCardFiles(op.boardId, op.cardId, op.back);
  }

  /** Resolves once no write is in progress. */
  async idle(): Promise<void> {
    while (this.flushing) await new Promise((r) => setTimeout(r, 20));
  }

  /** Retries now, skipping the wait; resolves once the attempt is over. */
  async retryNow(): Promise<void> {
    this.attempt = 0;
    await this.flush();
    await this.idle();
  }

  /** Stops writing (the folder is being changed); resolves once the write in progress is through. */
  hold(): Promise<void> {
    this.held = true;
    clearTimeout(this.retryTimer);
    return this.idle();
  }

  /** Writes again, after hold(). */
  release(): void {
    this.held = false;
    void this.flush();
  }

  /** The app shows this queue: it may write (again, after dispose). */
  open(): void {
    this.held = false;
  }

  /** The app no longer shows this queue: nothing more is written, no retry is left waiting. */
  dispose(): void {
    this.held = true;
    clearTimeout(this.retryTimer);
  }
}
