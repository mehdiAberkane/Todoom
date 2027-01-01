// What WordPress.org says of the boards' plugins (TOD-336), for the todoom MCP server. The
// same questions as the application's (sites.rs), for the plugins allowed on this computer.
import type { Board } from "../src/types";
import { eachAtOnce } from "../src/lib/atOnce";
import ASKS from "../src/lib/pluginAsks.json";
import { MAX_WATCHED } from "../src/lib/reviewWatch";
import { reviewError } from "../src/lib/reviews";
import { reviewErrorText } from "../src/lib/reviewErrorText";
import { askPlugin, isPluginSlug, parsePlugin, pluginKey, pluginUrl, type PluginAsk, type PluginInfo } from "../src/lib/wpPlugin";
import { forgeAccess } from "./forge";
import { TodoomError } from "./store";
import { VERSION } from "./version";

const TIMEOUT_MS = 25_000;
const MAX_ANSWER = 4 * 1024 * 1024;

interface SiteAsk {
  method: string;
  url: string;
  depth?: string;
  body?: string;
}

/** Asks a site: no redirect followed, at most MAX_ANSWER; the errors are the application's codes. */
export async function askSite(ask: SiteAsk, get: typeof fetch = fetch): Promise<string> {
  let answer: Response;
  try {
    answer = await get(ask.url, {
      method: ask.method,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "User-Agent": `Todoom/${VERSION}`, ...(ask.depth ? { Depth: ask.depth } : {}), ...(ask.body ? { "Content-Type": "text/xml" } : {}) },
      body: ask.body,
    });
  } catch (e) {
    throw new Error(`failed:${e instanceof Error ? (e.name === "TimeoutError" ? "timeout" : e.message) : e}`, { cause: e });
  }
  if (answer.status === 404 || answer.status === 410) throw new Error("notfound");
  if (!answer.ok) throw new Error(`failed:HTTP ${answer.status}`);
  const kept: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (answer.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_ANSWER) throw new Error("failed:answer too long");
    kept.push(chunk);
  }
  return Buffer.concat(kept).toString("utf8");
}

export function pluginAsk(slug: string, what: PluginAsk): SiteAsk {
  const ask: SiteAsk = ASKS[what];
  if (!isPluginSlug(slug)) throw new Error("badrepo");
  return { ...ask, url: ask.url.replace("{slug}", slug) };
}

/** The plugins of the boards, or of one, as they are online; those not allowed here are said, never asked. */
export async function pluginStatus(
  { boards, board }: { boards: Board[]; board?: Board },
  read = (slug: string, what: PluginAsk) => askSite(pluginAsk(slug, what)),
  allowed: Record<string, boolean> = forgeAccess().repos,
) {
  const named = new Map<string, Board[]>();
  for (const b of board ? [board] : boards) {
    const slug = b.archivedAt ? null : parsePlugin(b.plugin);
    if (slug) named.set(slug, [...(named.get(slug) ?? []), b]);
  }
  if (board && !named.size) throw new TodoomError(`« ${board.name} » n'a pas de plugin WordPress.org (update_board, plugin)`);
  const infos = new Map<string, PluginInfo>();
  const unread = new Map<string, string>();
  const may = [...named.keys()].filter((slug) => allowed[pluginKey(slug)] === true).slice(0, MAX_WATCHED);
  await eachAtOnce(may, 2, async (slug) => {
    try {
      infos.set(slug, await askPlugin(slug, read));
    } catch (e) {
      unread.set(slug, reviewErrorText(reviewError(e)));
    }
  });
  const names = (slug: string) => named.get(slug)!.map((b) => b.name);
  return {
    checkedAt: new Date().toISOString(),
    plugins: [...infos.values()].map(({ slug, ...info }) => ({ boards: names(slug), plugin: slug, url: pluginUrl(slug), ...info, versions: info.versions.slice(0, 20) })),
    // Only the user allows one, in the application.
    notRead: [...named.keys()].filter((slug) => !infos.has(slug)).map((slug) => ({ boards: names(slug), plugin: slug, why: unread.get(slug) ?? "Pas autorisé sur cet ordinateur : l'utilisateur l'autorise dans le panneau « PR/MR » du tableau." })),
  };
}
