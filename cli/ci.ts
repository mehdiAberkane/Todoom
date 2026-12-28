// `todoom ci` and the MCP tool ci_runs (TOD-288): the « CI/CD » page, read as the page does.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CiWatch, jobsKey, type PastStore } from "../src/lib/ciWatch";
import { ciReport, failuresOf, restOf, runDetail } from "../src/lib/ciReport";
import { namedMachines } from "../src/lib/ciMachines";
import { t } from "../src/lib/i18n";
import { hostAllowed } from "../src/lib/reviews";
import { boardRepos, watchedRepos } from "../src/lib/reviewWatch";
import type { Board, MachineName } from "../src/types";
import { forgeAccess, readCi, type ForgeAccess } from "./forge";
import { defaultSnapshotDir, TodoomError } from "./store";
import { byName } from "./store/base";

/** Finished runs given when no number is asked. */
export const CI_LIMIT = 10;
/** Failures whose cause is looked for at each question. */
const MAX_CAUSES = 15;
/** Finished runs whose jobs are read to find those of a machine. */
const MAX_SEARCHED = 60;

/** The past runs of the command, on this computer, beside the application's own files. */
export function pastFile(path = join(dirname(defaultSnapshotDir()), "ci-past.json")): PastStore {
  return {
    load: () => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
    save: (text) => {
      // Only a memory: when it can't be written, the next question asks again.
      try {
        mkdirSync(dirname(path), { recursive: true });
        const temp = `${path}.${process.pid}.tmp`;
        writeFileSync(temp, text);
        renameSync(temp, path);
      } catch {
        /* see above */
      }
    },
  };
}

export const newCiWatch = () => new CiWatch({ readCi }, pastFile());

export interface CiQuestion {
  /** Only this one's repository. */
  board?: Board;
  /** The id of one run, for its jobs. */
  run?: string;
  limit?: number;
  /** Only what ran on this one, by the name the page shows. */
  machine?: string;
}

/** The CI of the boards' repositories, asked now. */
export async function ciPage(boards: Board[], { board, run, limit = CI_LIMIT, machine }: CiQuestion, watch: CiWatch, access: ForgeAccess = forgeAccess(), names: readonly MachineName[] = []) {
  const from = board ? [board] : boards;
  const named = boardRepos(from);
  if (board && !named.length) throw new TodoomError(`« ${board.name} » n'a pas de dépôt GitHub ou GitLab (todoom board ${board.key ?? "<tableau>"} --repo <adresse>)`);
  const watched = watchedRepos(from, access.hosts, access.repos);
  await watch.look(
    watched.map((w) => w.repo),
    true,
  );
  const checkedAt = new Date().toISOString();
  if (run !== undefined) {
    const found = watched.flatMap((w) => (watch.state.repos[w.key]?.runs ?? []).filter((r) => r.id === run).map((r) => ({ w, run: r })));
    if (!found.length) throw new TodoomError(`Exécution introuvable parmi les 30 dernières de chaque dépôt lu : ${run} (son « id », donné par todoom ci)`);
    if (found.length > 1) throw new TodoomError(`Plusieurs dépôts ont une exécution ${run} : précise le tableau`);
    await watch.showJobs([{ repo: found[0].w.repo, run: found[0].run }], true);
    if (!watch.state.jobs[jobsKey(found[0].w.repo, found[0].run)]) throw new TodoomError(`Les jobs de l'exécution ${run} n'ont pas pu être lus`);
    return { checkedAt, ...runDetail(found[0].w, found[0].run, watch.state, Date.now(), true, names) };
  }
  await watch.showJobs(failuresOf(watched, watch.state, Date.now()).slice(0, MAX_CAUSES).map(({ w, run: r }) => ({ repo: w.repo, run: r })));
  if (machine) await watch.showJobs(restOf(watched, watch.state, Date.now()).rest.slice(0, MAX_SEARCHED).map(({ w, run: r }) => ({ repo: w.repo, run: r })));
  const only = machine ? byName(namedMachines(Object.values(watch.state.jobs), names).map((m) => ({ ...m, id: m.ids[0]! })), machine, "Machine") : undefined;
  const report = ciReport(watched, watch.state, Date.now(), limit, names, only);
  // Not allowed here: said, never asked. Only the user allows one, in the application.
  const closed = named
    .filter((w) => access.repos[w.key] !== true || !hostAllowed(w.repo, access.hosts))
    .map((w) => ({ board: w.board.name, repo: `${w.repo.host}/${w.repo.path}`, why: t("ci.notAllowedHere") }));
  return { checkedAt, ...report, notRead: [...report.notRead, ...closed] };
}

