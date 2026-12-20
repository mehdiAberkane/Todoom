// A small Markdown reader for descriptions and comments. It returns a tree of
// plain objects that the Markdown component turns into React elements: no
// HTML is ever produced or injected, so nothing in a ticket can run as code.
// Links only lead to http(s) addresses; everything else stays text.

export type Inline =
  | { t: "text"; v: string }
  | { t: "code"; v: string }
  | { t: "path"; v: string }
  | { t: "strong"; c: Inline[] }
  | { t: "em"; c: Inline[] }
  | { t: "link"; href: string; c: Inline[] };

export interface ListItem {
  c: Inline[];
  /** null for a plain item, true / false for a checkbox. */
  task: boolean | null;
  /** Line of the item in the source, to tick its box there. */
  line: number;
  /** 0 at the left margin, 1 for an item indented under another… */
  level: number;
}

export type Block =
  | { t: "p"; lines: Inline[][] }
  | { t: "h"; level: number; c: Inline[] }
  | { t: "code"; lang: string; v: string }
  | { t: "quote"; lines: Inline[][] }
  | { t: "list"; ordered: boolean; items: ListItem[] }
  | { t: "hr" };

// Earliest match wins; groups: 1 code, 2-3 link, 4 bare address, 5-6 bold, 7-8 italic, 9 file path.
const INLINE =
  /(`[^`\n]+`)|\[([^[\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|(?<![\w*])\*([^*\s][^*\n]*?)\*(?![\w*])|(?<!\w)_([^_\s][^_\n]*?)_(?!\w)|([A-Za-z]:\\[^\s"'<>|*?]+|(?<![\w./-])(?:\.{1,2}\/|~\/)?[\w.-]+(?:\/[\w.-]+)+\.[A-Za-z0-9]{1,8}\b)/g;

/** A longer line is shown as it is: looking for formatting in it could freeze the window. */
const MAX_FORMATTED_LINE = 8_000;

const textOf = (nodes: Inline[]): string => nodes.map((n) => ("v" in n ? n.v : textOf(n.c))).join("");

/** A link's text holds no link of its own: a click on it goes where the link goes. */
const unlinked = (nodes: Inline[]): Inline[] =>
  nodes.flatMap((n): Inline[] => (n.t === "link" ? unlinked(n.c) : "c" in n ? [{ ...n, c: unlinked(n.c) }] : [n]));

/**
 * The real host of a link whose text shows the address of another site
 * (« [https://github.com/…](https://elsewhere/…) »), else null.
 */
export function disguisedHost(shown: Inline[], href: string): string | null {
  const text = textOf(shown).trim();
  if (!/^(https?:\/\/|www\.)|^[\w-]+(\.[\w-]+)*\.(com|org|net|io|fr|dev|app)(\/|$)/i.test(text)) return null;
  const host = (address: string) => {
    try {
      return new URL(/^https?:/i.test(address) ? address : `https://${address}`).hostname.replace(/^www\./, "");
    } catch {
      return null;
    }
  };
  const real = host(href);
  return real && host(text.split(/\s/)[0]) !== real ? real : null;
}

export function parseInline(text: string): Inline[] {
  if (text.length > MAX_FORMATTED_LINE) return [{ t: "text", v: text }];
  const out: Inline[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const at = m.index!;
    if (at > last) out.push({ t: "text", v: text.slice(last, at) });
    if (m[1]) out.push({ t: "code", v: m[1].slice(1, -1) });
    else if (m[2]) out.push({ t: "link", href: m[3], c: unlinked(parseInline(m[2])) });
    else if (m[4]) out.push({ t: "link", href: m[4], c: [{ t: "text", v: m[4] }] });
    else if (m[5] ?? m[6]) out.push({ t: "strong", c: parseInline((m[5] ?? m[6])!) });
    else if (m[7] ?? m[8]) out.push({ t: "em", c: parseInline((m[7] ?? m[8])!) });
    else if (m[9]) out.push({ t: "path", v: m[9] });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ t: "text", v: text.slice(last) });
  return out;
}

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TASK = /^\[([ xX])\]\s+/;

// The block marks are found by code or by expressions that can't backtrack: a line
// can be 100 000 characters, and « # a      …      b » took seconds (TOD-221).

/** ```lang or ~~~lang alone on its line: the mark and the language. */
function fenceOf(line: string): { mark: string; lang: string } | null {
  const s = line.trim();
  const mark = s.slice(0, 3);
  if (mark !== "```" && mark !== "~~~") return null;
  const lang = s.slice(3).trim();
  return /^[\w+-]*$/.test(lang) ? { mark, lang } : null;
}

/** A heading's text without its closing #s (« ## Title ## »), kept in « C# ». */
function headingText(rest: string): string {
  const s = rest.trimEnd();
  let end = s.length;
  while (end > 0 && s[end - 1] === "#") end--;
  return end === 0 || /\s/.test(s[end - 1]) ? s.slice(0, end).trimEnd() : s;
}

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = fenceOf(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence.mark)) body.push(lines[i++]);
      i++; // the closing fence (or the end of the text)
      blocks.push({ t: "code", lang: fence.lang, v: body.join("\n") });
      continue;
    }
    const heading = line.match(/^(#{1,6})[ \t]+(.*)$/);
    if (heading) {
      blocks.push({ t: "h", level: heading[1].length, c: parseInline(headingText(heading[2])) });
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ t: "hr" });
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quoted: Inline[][] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quoted.push(parseInline(lines[i++].replace(/^\s*>\s?/, "")));
      blocks.push({ t: "quote", lines: quoted });
      continue;
    }
    const first = line.match(LIST_ITEM);
    if (first) {
      const ordered = /\d/.test(first[2]);
      const items: ListItem[] = [];
      while (i < lines.length) {
        const m = lines[i].match(LIST_ITEM);
        if (!m || /\d/.test(m[2]) !== ordered) break;
        const task = m[3].match(TASK);
        items.push({
          c: parseInline(task ? m[3].slice(task[0].length) : m[3]),
          task: task ? task[1] !== " " : null,
          line: i,
          level: Math.min(4, Math.floor(m[1].replace(/\t/g, "  ").length / 2)),
        });
        i++;
      }
      blocks.push({ t: "list", ordered, items });
      continue;
    }
    // The first line always goes in: a line that only looks like the start of another
    // block (« ```` », « ``` text ») looped forever, until the window ran out of memory.
    const para: Inline[][] = [parseInline(lines[i++])];
    while (i < lines.length && lines[i].trim() && !LIST_ITEM.test(lines[i]) && !/^(#{1,6}[ \t]|\s*>)/.test(lines[i]) && !fenceOf(lines[i])) {
      para.push(parseInline(lines[i++]));
    }
    blocks.push({ t: "p", lines: para });
  }
  return blocks;
}

/** The source with the checkbox of `line` ticked or unticked. */
export function toggleTask(source: string, line: number): string {
  const lines = source.split("\n");
  const m = lines[line]?.match(/^(\s*([-*+]|\d+[.)])\s+)\[([ xX])\]/);
  if (!m) return source;
  lines[line] = `${m[1]}[${m[3] === " " ? "x" : " "}]${lines[line].slice(m[0].length)}`;
  return lines.join("\n");
}
