// The latest commits of a board's SVN repository (TOD-340), for the todoom MCP server: the
// application's questions (sites.rs), once the repository is allowed on this computer.
import { t } from "../src/lib/i18n";
import { reviewError } from "../src/lib/reviews";
import { reviewErrorText } from "../src/lib/reviewErrorText";
import { refsIn } from "../src/lib/shortid";
import { boardSvn, parseSvnLog, svnKey, svnUrl, type SvnRepo } from "../src/lib/svn";
import ASKS from "../src/lib/svnAsks.json";
import type { Board } from "../src/types";
import { forgeAccess } from "./forge";
import { sendSite } from "./plugins";
import { TodoomError } from "./store";

export async function readSvn({ host, path }: SvnRepo, get: typeof fetch = fetch): Promise<string> {
  const at = (ask: { method: string; url: string; body: string }, revision = "") => ({ ...ask, url: ask.url.replace("{host}", host).replace("{path}", path), body: ask.body.replace("{revision}", revision) });
  const { youngest } = await sendSite(at(ASKS.head), get);
  if (!youngest) throw new Error("failed:not svn");
  return (await sendSite(at(ASKS.log, youngest), get)).text;
}

export async function svnLog(board: Board, read = readSvn, allowed: Record<string, boolean> = forgeAccess().repos) {
  const repo = boardSvn(board);
  if (!repo) throw new TodoomError(`« ${board.name} » n'a pas de dépôt SVN (update_board, svn ou plugin)`);
  // Only the user allows one, in the application.
  if (allowed[svnKey(repo)] !== true) throw new TodoomError(`${repo.host}/${repo.path} : ${t("ci.notAllowedHere")}`);
  try {
    const commits = parseSvnLog(await read(repo));
    return { board: board.name, repo: svnUrl(repo), commits: commits.map((c) => ({ ...c, cards: refsIn(c.message) })) };
  } catch (e) {
    throw new TodoomError(`${repo.host}/${repo.path} : ${reviewErrorText(reviewError(e))}`);
  }
}
