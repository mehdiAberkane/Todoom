export interface Label {
  id: string;
  name: string;
  color: string;
}

/** A priority level of a board; same shape as a label. */
export type Priority = Label;

export interface Column {
  id: string;
  name: string;
  /** Shown as a narrow strip (« Terminé », « Backlog »…); its cards are still there. */
  collapsed?: boolean;
  /** Most cards the column should hold; past it, the column is flagged. */
  limit?: number;
  /** Cards that stayed this many days in the column are archived (« Terminé » after 14 days). */
  archiveAfter?: number;
  /**
   * How the column orders its cards: "manual" (their order), or kept sorted by
   * "priority", "due", "created", "updated". Absent: by hand, but « Terminé »,
   * latest change first (see columnSort in sorting.ts). Agents take the cards
   * in this order.
   */
  sort?: string;
  /**
   * What the column means (TOD-205): "todo", "doing", "review", "done" or
   * "abandoned". Absent (or unknown): read from its name, « Terminé » done,
   * « Abandonné » / « Give Up » abandoned… (see columnRole in links.ts).
   */
  role?: string;
}

export interface Board {
  id: string;
  name: string;
  /** Prefix of the cards' short ids (SOL in SOL-42); given to each board automatically. */
  key?: string;
  /** Keys the board had before (TOD-277): their short ids (AS-30) still lead to its cards, and no other board may take them. */
  formerKeys?: string[];
  /** Context page: repository, rules, vocabulary, meaning of the columns. Read by agents before taking a ticket. */
  description?: string;
  columns: Column[];
  labels: Label[];
  /** How the cards' git branches are named, e.g. "{type}/{ref}-{slug}"; absent means that one. */
  branchFormat?: string;
  /** The board's repository (https://github.com/owner/repo, https://gitlab.com/group/project): its open pull/merge requests are shown beside the columns. */
  repo?: string;
  /** Its plugin on WordPress.org, by its short name (TOD-336): what is online is shown with the pull/merge requests. */
  plugin?: string;
  /** Its SVN repository, or a folder of it, by its https address (TOD-340): its latest commits are shown there too. */
  svn?: string;
  /**
   * When a card's pull/merge request is merged (TOD-69): nothing, offer to move the
   * card, or move it; to columnId, else the column named « A verifier ». Absent: offer.
   */
  onMerge?: { action: "none" | "propose" | "move"; columnId?: string };
  /** "review": a card in « A verifier » no longer blocks those depending on it (TOD-102). Absent: only once finished. */
  dependencyDoneAt?: "review";
  /** The highest number of a card taken to the archive (TOD-124): new cards are numbered above it. */
  archivedNumber?: number;
  /** Priority levels, highest first; absent means the defaults P1, P2, P3. */
  priorities?: Priority[];
  /** A card without a color of its own takes its priority's (P1 red, P2 orange, P3 green); false turns that off. */
  colorByPriority?: boolean;
  /** Fractional position in the sidebar; absent on boards created before reordering existed. */
  order?: number;
  /** The id of its category in the sidebar (TOD-203); absent, or a category that no longer exists: none. */
  category?: string;
  /** Who works on the board, written by the user (TOD-208): « PC-Main + Claude ». Free text, one line. */
  workingOn?: string;
  /** Set when the board is in the trash: hidden, restorable, deleted for good after a while. */
  archivedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
  /** The card this item became; the item then shows that card's state. */
  cardId?: string;
}

/** How a card relates to another, seen from the card that holds the link. */
/** partOf / hasPart (TOD-266): a card that groups others under one goal (an epic), with their progress. */
export type LinkType = "dependsOn" | "blocks" | "duplicateOf" | "duplicatedBy" | "relatesTo" | "partOf" | "hasPart";

export interface CardLink {
  type: LinkType;
  /** Id of the other card, on any board. */
  cardId: string;
}

export type MergeRequestState = "open" | "merged" | "closed";

export interface MergeRequest {
  /** Web address of the merge request (GitLab) or pull request (GitHub). */
  url: string;
  state: MergeRequestState;
}

export interface Card {
  id: string;
  /** Short number on its board: 42 in SOL-42. Absent until given one. */
  number?: number;
  boardId: string;
  columnId: string;
  /** Fractional position inside the column: moving a card rewrites only that card. */
  order: number;
  title: string;
  description: string;
  labels: string[];
  /** Id of one of the board's priority levels, or null. */
  priority: string | null;
  /** YYYY-MM-DD */
  due: string | null;
  /** The day the work starts (YYYY-MM-DD): the calendar shows the card from there to its due date. */
  start?: string | null;
  /** How long the work should take, in hours; the columns add them up. */
  estimate?: number | null;
  /** A reminder, in the time of the computer that reads it (YYYY-MM-DDTHH:MM). */
  remindAt?: string | null;
  /** Time really worked on the card (TOD-267): a stretch per timer run or written by hand. */
  time?: TimeEntry[];
  checklist: ChecklistItem[];
  /** Links to other cards; each link is also stored, reversed, on the other card. */
  links: CardLink[];
  /** Git branch of the work on this card. */
  branch: string | null;
  mergeRequest: MergeRequest | null;
  /** A color band at the top of the card (one of the palette's), or null/absent for none. */
  color?: string | null;
  /** A routine: when the card reaches a « done » column, the next one is made, due one period later. */
  repeat?: { every: "day" | "week" | "month" } | null;
  /** The next card of a routine waits off the board until this day (YYYY-MM-DD), a few days before it is due. */
  wakeOn?: string | null;
  /** Who is working on the card, or null when nobody is. */
  claimedBy: Claim | null;
  /** Set when the card is archived: it leaves the board but can be restored. */
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A stretch of time worked on a card (TOD-267). */
export interface TimeEntry {
  id: string;
  /** ISO stamps; `end` is null while the timer runs. */
  start: string;
  end: string | null;
  /** Who worked: the computer, and the agent when it wasn't by hand. */
  by: Author;
  /** Written by hand, not timed. */
  manual?: true;
}

/** Who wrote a comment or made a change: the computer, and the agent or conversation when it wasn't by hand. */
export interface Author {
  host: string;
  agent?: string;
  conversation?: string;
}

/** Who took a card, and when: also a lock other agents and conversations respect. */
export interface Claim extends Author {
  at: string;
}

/** A file attached to a card; the file itself is boards/<board>/attachments/<card>/<file>. */
export interface Attachment {
  id: string;
  cardId: string;
  /** The name it had when attached. */
  name: string;
  /** Its media type, e.g. image/png. */
  type: string;
  size: number;
  /** The stored file's name, next to this description. */
  file: string;
  createdAt: string;
  author: Author;
}

/** A comment on a card: boards/<board>/comments/<card>/<id>.json. */
export interface CardComment {
  id: string;
  cardId: string;
  createdAt: string;
  author: Author;
  text: string;
  /** When its author last corrected it (TOD-165). */
  editedAt?: string;
}

export type HistoryField =
  | "created"
  | "column"
  | "title"
  | "priority"
  | "labels"
  | "due"
  | "description"
  | "archived"
  | "branch"
  | "mergeRequest"
  | "claimedBy"
  | "board";

/** One change of a card. from/to are names as they were at the time. */
export interface HistoryEvent {
  at: string;
  by: Author;
  field: HistoryField;
  from?: string | null;
  to?: string | null;
}

/** boards/<board>/history/<card>/<writer>.json: the changes made by one computer or tool. */
export interface HistoryFile {
  cardId: string;
  writer: string;
  events: HistoryEvent[];
}

/** What an agent watching a board is doing: boards/<board>/agents/<computer>-agent.json, written by the agent. */
export interface AgentStatus {
  host: string;
  agent: string;
  state: "idle" | "working" | "stopped";
  card: { id: string; title: string } | null;
  /** When the current state began. */
  since: string;
  /** Last time the agent wrote it; a stale one means the agent stopped without saying so. */
  heartbeat: string;
  pollSeconds?: number;
}

/** App-wide preferences, stored once in the data folder so every machine shares them. */
export interface AppSettings {
  /** Background image as a compressed JPEG data URL, or null for the plain dark background. */
  background: string | null;
  /** In settings.json, the file at the top of the folder that holds the shared image, `background` being null there (TOD-254). */
  backgroundFile?: string;
  /** How much the background is darkened to keep cards readable, from 0 to 0.9. */
  backgroundDim: number;
  /** Interface language; null follows the system's language. */
  language: "fr" | "en" | null;
  /** Columns shown in « My work », by name; absent means the usual ones (En cours, A verifier…). */
  myWorkColumns?: string[];
  /** PR/MR popups (new one, CI failed, merged), for the boards with a repository; absent means all on. */
  reviewNotifications?: { enabled?: boolean; opened?: boolean; ciFailed?: boolean; merged?: boolean; releaseStarted?: boolean; releaseFinished?: boolean; pluginTopics?: boolean };
  /**
   * Absent means on, for « A verifier » and « Echec », and for due dates. `enabled` is the switch
   * for every notification, those of `reviewNotifications` too (TOD-299); `cards`, for the cards' only.
   */
  notifications?: { enabled?: boolean; cards?: boolean; columns?: string[]; due?: boolean };
  /** Template a new board starts from: "simple", "dev" or "copy:<board id>"; absent means "dev". */
  boardTemplate?: string;
  /** Absent means dark; "system" follows the computer's setting. */
  theme?: "dark" | "light" | "system";
  /** The palette (TOD-132): "base" when absent; one the app doesn't know shows as "base". */
  palette?: string;
  /** Smaller cards: title, short id and colored label marks only. */
  compact?: boolean;
  /** Daily snapshots of the data folder kept on each computer; absent means 14. */
  snapshotKeep?: number;
  /** Board the quick capture adds ideas to; absent means one named « Global », else the first. */
  captureBoard?: string;
  /** Plain text summaries of the boards for the phone (« lecture » folder); absent means on. */
  readingCopy?: boolean;
  /** Also a summary of each past week in « lecture » (TOD-71); absent means on, when readingCopy is. */
  weeklySummary?: boolean;
  /** Ideas dropped from the phone into « boîte de réception » become cards; absent means on. */
  inbox?: boolean;
  /** The user's card templates (TOD-192), for every board and computer; the three built-in ones aren't in it. */
  cardTemplates?: CustomTemplate[];
  /** Categories grouping the boards in the sidebar (TOD-203), in their order; each board says its own. */
  boardCategories?: BoardCategory[];
  /** Names the user gave to the machines that run the CI (TOD-294), in place of the detected ones. */
  ciMachines?: MachineName[];
  /** Hours without anything written after which a claim looks forgotten (TOD-332); absent: 24. */
  claimHours?: number;
  /** The same for a card still in the column to take from; absent: 4. */
  claimTodoHours?: number;
  /** Saved views (TOD-166), shared by every computer since TOD-329. */
  savedViews?: SavedView[];
  updatedAt: string;
}

/** A filter given a name (views.ts), on one board or on all of them. */
export interface SavedView {
  id: string;
  name: string;
  /** The board it filters, or null for every board. */
  boardId: string | null;
  query: string;
  /** Label names. */
  labels: string[];
  /** Priority level names. */
  priorities: string[];
  due: "" | "overdue" | "today" | "week" | "none";
  /** The finished and abandoned cards too: left out unless asked for (TOD-329). */
  closed?: boolean;
  /** Only the columns that have one of these roles. */
  roles?: ("todo" | "doing" | "review" | "done" | "abandoned")[];
  /** Only the cards somebody works on, or only the others. */
  claim?: "taken" | "free";
  /** Only a parent card and those grouped under it. */
  parent?: string;
  /** With no board: only those of this category (its id). */
  category?: string;
  /** Opens on its own page even when it is of one board: made from a search (TOD-334). */
  page?: boolean;
}

/** A machine of the CI page, by what the forge knows it by (ciMachines.ts). */
export interface MachineName {
  id: string;
  name: string;
}

/** A category of boards in the sidebar (TOD-203). */
export interface BoardCategory {
  id: string;
  name: string;
}

/** A card template of the user's. Labels and priority by name: a board without them does without. */
export interface CustomTemplate {
  name: string;
  description: string;
  checklist: string[];
  labels: string[];
  priority?: string;
}

/** A data file read from the folder. */
export interface FileEntry {
  /** Relative to the data folder, always with "/" separators. */
  path: string;
  content: string;
}

export interface Presence {
  host: string;
  at: string;
  /** The app's version (TOD-263), for the todoom command of that computer. */
  version?: string;
}

/** A load of the data folder: the files read, and those not available yet (Google Drive still downloading them). */
export interface Loaded {
  /** Data files over MAX_DATA_FILE_BYTES: not read, listed as ignored (absent from older app versions). */
  tooBig?: { path: string; size: number }[];
  /** Data files that aren't UTF-8 text: listed as ignored, never overwritten (TOD-219; absent from older versions). */
  notUtf8?: string[];
  files: FileEntry[];
  pending: string[];
  /** The state of the data files but the heartbeats (absent from the browser backend, which always sends everything). */
  revision?: string;
  /** Nothing but heartbeats changed since the revision asked from: `files` holds the heartbeats only. */
  unchanged?: boolean;
  /** What the app's backend measured of the load (TOD-262; absent from the browser's). */
  stats?: { listed: number; listingMs: number; totalMs: number; read: number; cached: number };
}
