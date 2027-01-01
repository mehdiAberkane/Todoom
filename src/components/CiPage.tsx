import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { Board, MachineName } from "../types";
import { backend } from "../lib/backend";
import { byStage, causeOf, clock, elapsed, finishedRuns, isFinished, isGoing, isOpen, mainSteps, progressOf, settledFailures, standingFailures, type CiJob, type CiJobs, type CiRun, type CiStatus } from "../lib/ci";
import { forecast, jobKey, jobLate, type Forecast, type PastRun } from "../lib/ciPast";
import { ciWatch } from "../lib/ciLive";
import { machineIds, machineName, namedMachines, ranOn, waitsFor, type NamedMachine } from "../lib/ciMachines";
import { jobsKey, type CiState } from "../lib/ciWatch";
import { t, tn } from "../lib/i18n";
import { openExternal } from "../lib/open";
import { hostAllowed } from "../lib/reviews";
import { boardRepos, watchedRepos, type WatchedRepo } from "../lib/reviewWatch";
import { limitedText } from "../lib/reviewErrorText";
import { formatDuration } from "../lib/timeline";
import { formatDateTime, localGet, localSet } from "../lib/utils";
import { CiMachineFilter } from "./CiMachineFilter";
import { Consent } from "./Consent";
import { RepoAccess } from "./RepoAccess";
import { ReviewErrorText } from "./ReviewsPanel";
import { Spinner } from "./ui";

/**
 * « CI/CD » (TOD-285): what runs right now in the repositories of every board, as Jenkins
 * shows it: where each one is, its jobs and their steps, the time spent. Read through gh or
 * glab (ciWatch.ts), only while the page is shown.
 */
export function CiPage({ boards, machineNames, onNameMachines }: { boards: Board[]; machineNames: readonly MachineName[]; onNameMachines: (names: MachineName[]) => void }) {
  const state = useSyncExternalStore(
    useCallback((changed) => ciWatch.onChange(changed), []),
    () => ciWatch.state,
  );
  const [now, setNow] = useState(Date.now);
  const [access, setAccess] = useState<{ hosts: Record<string, boolean>; repos: Record<string, boolean> } | null>(null);
  const [reading, setReading] = useState(false);
  const [compact, setCompact] = useState(() => localGet(COMPACT_KEY) === "1");
  const toggleCompact = () => {
    localSet(COMPACT_KEY, compact ? "0" : "1");
    setCompact(!compact);
  };
  const readAccess = useCallback(async () => {
    const [hosts, repos] = await Promise.all([backend.forgeHosts(), backend.forgeRepos()]);
    setAccess({ hosts, repos: repos ?? {} });
  }, []);
  useEffect(() => void readAccess().catch(() => setAccess({ hosts: {}, repos: {} })), [readAccess]);

  const named = useMemo(() => boardRepos(boards), [boards]);
  const watched = useMemo(() => (access ? watchedRepos(boards, access.hosts, access.repos) : []), [boards, access]);

  // Every second: the times move, and the repositories whose turn has come are asked (ciWatch says which).
  useEffect(() => {
    const repos = watched.map((w) => w.repo);
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      setNow(Date.now());
      void ciWatch.look(repos);
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [watched]);

  // The machines of the jobs read so far, under the names the user gave them (TOD-294).
  const machines = useMemo(() => namedMachines(Object.values(state.jobs), machineNames), [state.jobs, machineNames]);
  const [machineId, setMachineId] = useState<string | null>(null);
  const machine = machines.find((m) => machineId !== null && m.ids.includes(machineId));
  const shownOn = ({ w, run }: { w: WatchedRepo; run: CiRun }) => !machine || ranOn(state.jobs[jobsKey(w.repo, run)], machine);

  // Where the last CI of each repository ran, for the list: read when the list is about to open.
  const lookForMachines = () => {
    void ciWatch.showJobs(watched.flatMap((w) => finishedRuns(state.repos[w.key]?.runs ?? []).slice(0, 1).map((run) => ({ repo: w.repo, run }))));
  };

  const refresh = async () => {
    setReading(true);
    await ciWatch.look(watched.map((w) => w.repo), true);
    setReading(false);
  };

  const going = watched
    .flatMap((w) => (state.repos[w.key]?.runs ?? []).filter((r) => isGoing(r.status)).map((run) => ({ w, run })))
    .filter(shownOn)
    .sort((a, b) => Number(b.run.status === "running") - Number(a.run.status === "running") || a.run.createdAt.localeCompare(b.run.createdAt));
  const held = watched.flatMap((w) => (state.repos[w.key]?.runs ?? []).filter((r) => r.status === "approval").map((run) => ({ w, run }))).filter(shownOn);
  // One line for a forge that refuses, not one per repository (TOD-307).
  const refusing = watched.filter((w, i) => state.paused[w.repo.host]?.refused && state.paused[w.repo.host].until > now && watched.findIndex((o) => o.repo.host === w.repo.host) === i).map((w) => w.repo);
  const failed = watched.filter((w) => state.repos[w.key]?.error && state.repos[w.key].error!.code !== "limited");
  const unread = watched.filter((w) => !state.repos[w.key]).length;
  const unasked = access ? named.filter((w) => !(w.key in access.repos)) : [];
  // A server of one's own is asked by itself, once one of its repositories is allowed.
  const hosts = access ? [...new Set(named.filter((w) => access.repos[w.key] && !hostAllowed(w.repo, access.hosts)).map((w) => w.repo.host))].filter((h) => !(h in access.hosts)) : [];
  const answerHost = (host: string, allowed: boolean) => void backend.setForgeHost(host, allowed).then(readAccess).catch(() => {});

  return (
    <div className={`metrics ci-page ${compact ? "ci-compact" : ""}`}>
      <header className="metrics-head">
        <h1>{t("ci.title")}</h1>
        {watched.length > 0 && (
          <button className="btn-ghost small" onClick={() => void refresh()} disabled={reading} title={t("ci.refreshTitle")}>
            {reading ? "…" : "⟳"} {t("ci.refresh")}
          </button>
        )}
        {watched.length > 0 && (
          <button className={`btn-ghost small ${compact ? "on" : ""}`} onClick={toggleCompact} aria-pressed={compact} title={t(compact ? "ci.compactOff" : "ci.compactOn")}>
            ☰ {t("ci.compact")}
          </button>
        )}
        {watched.length > 0 && <CiMachineFilter onLook={lookForMachines} machines={machines} chosen={machine} onChoose={setMachineId} names={machineNames} onRename={onNameMachines} />}
      </header>

      {access && !named.length && <p className="muted">{t("ci.noRepo")}</p>}
      {hosts.map((host) => (
        <Consent key={host} title={t("reviews.host.ask", { host })} why={t("reviews.host.why", { host })} onAllow={() => answerHost(host, true)} onRefuse={() => answerHost(host, false)} />
      ))}
      {unasked.length > 0 && (
        <details className="ci-access" open={!watched.length}>
          <summary>{tn("ci.unasked", unasked.length)}</summary>
          <RepoAccess boards={boards} onChange={() => void readAccess()} />
        </details>
      )}
      {access && named.length > 0 && !watched.length && !unasked.length && !hosts.length && <p className="muted">{t("ci.noneAllowed")}</p>}

      {refusing.map((repo) => (
        <p key={repo.host} className="reviews-error">
          {limitedText(repo.forge === "github" ? "gh" : "glab", state.paused[repo.host].until - now)} {t("ci.limitedKept")}
        </p>
      ))}

      {held.length > 0 && (
        <section aria-label={t("ci.held")}>
          <h2 className="ci-sub">{t("ci.held")}</h2>
          <ul className="ci-runs">
            {held.map(({ w, run }) => (
              <RunLine key={jobsKey(w.repo, run)} w={w} run={run} jobs={state.jobs[jobsKey(w.repo, run)]} past={undefined} now={now} compact={compact} machines={machines} />
            ))}
          </ul>
        </section>
      )}

      {watched.length > 0 && (
        <section aria-label={t("ci.going")}>
          <h2 className="ci-sub">{t("ci.going")}</h2>
          {going.length > 0 ? (
            <ul className="ci-runs">
              {going.map(({ w, run }) => (
                <RunLine key={jobsKey(w.repo, run)} w={w} run={run} jobs={state.jobs[jobsKey(w.repo, run)]} past={state.past[w.key]} now={now} compact={compact} machines={machines} />
              ))}
            </ul>
          ) : (
            <p className="muted">{unread ? t("ci.reading") : t(machine ? "ci.nothingOnMachine" : "ci.nothing")}</p>
          )}
        </section>
      )}

      {watched.length > unread && <FinishedRuns watched={watched} state={state} now={now} compact={compact} machines={machines} machine={machine} />}

      {failed.length > 0 && (
        <section className="ci-errors" aria-label={t("ci.errors")}>
          <h2 className="ci-sub">{t("ci.errors")}</h2>
          {failed.map((w) => (
            <div key={w.key}>
              <strong>
                {w.repo.host}/{w.repo.path}
              </strong>
              <ReviewErrorText error={state.repos[w.key].error!} />
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

const ICON: Record<CiStatus, string> = { running: "", waiting: "◌", success: "✓", failure: "✕", canceled: "⊘", skipped: "–", manual: "▷", approval: "✋" };

/** A state's icon, with its name for a screen reader and on hover. */
function StatusIcon({ status, optional }: { status: CiStatus; optional?: boolean }) {
  const name = optional && status === "failure" ? t("ci.status.allowed") : t(`ci.status.${status}`);
  return (
    <span className={`ci ci-${optional && status === "failure" ? "allowed" : status}`} role="img" aria-label={name} title={name}>
      {status === "running" ? <Spinner /> : ICON[status]}
    </span>
  );
}

/** « 1 »: one line per run, on this computer only (TOD-295). */
const COMPACT_KEY = "todoom.ciCompact";

/** Finished runs whose jobs are read to find those of a machine: one question each, once. */
const SEARCHED = 60;

/** Finished runs shown before « see more », and how many more each time. */
const SHOWN_FINISHED = 5;
const MORE_FINISHED = 15;
/** Failures to fix whose cause is read by itself. */
const CAUSES = 15;
const RESULTS = ["failure", "success", "canceled", "settled"] as const;

/** The latest finished runs (TOD-287): the failures nobody has fixed yet, then the others. */
function FinishedRuns({ watched, state, now, compact, machines, machine }: { watched: WatchedRepo[]; state: CiState; now: number; compact: boolean; machines: NamedMachine[]; machine: NamedMachine | undefined }) {
  const [project, setProject] = useState("");
  const [result, setResult] = useState("");
  const [limit, setLimit] = useState(SHOWN_FINISHED);
  const [searched, setSearched] = useState(SEARCHED);
  const from = watched.filter((w) => !project || w.key === project).map((w) => ({ w, runs: state.repos[w.key]?.runs ?? [], branches: state.branches[w.key] }));
  // To the hour: the page redraws every second.
  const hour = Math.floor(now / 3_600_000) * 3_600_000;
  const latest = (a: { run: CiRun }, b: { run: CiRun }) => (b.run.finishedAt ?? b.run.createdAt).localeCompare(a.run.finishedAt ?? a.run.createdAt);
  const failures = !result || result === "failure" ? from.flatMap(({ w, runs, branches }) => standingFailures(runs, hour, branches).map((run) => ({ w, run }))).sort(latest) : [];
  const first = new Set(failures.map(({ w, run }) => jobsKey(w.repo, run)));
  // Settled since, or tried again: history (TOD-289), shown only when asked for (TOD-292).
  const settled = new Set(from.flatMap(({ w, runs, branches }) => [...settledFailures(runs, branches)].map((id) => jobsKey(w.repo, { id }))));
  const others = from
    .flatMap(({ w, runs }) => finishedRuns(runs).map((run) => ({ w, run })))
    .filter(({ w, run }) => !first.has(jobsKey(w.repo, run)) && settled.has(jobsKey(w.repo, run)) === (result === "settled") && (!result || result === "settled" || run.status === result))
    .sort(latest);

  // Read by themselves, once each: what broke the failures. The others, only once unfolded
  // (TOD-307), or to find those of a machine, as far as the user asks (TOD-294).
  const looked = others.slice(0, machine ? searched : limit);
  const wanted = [...failures.slice(0, machine ? searched : CAUSES), ...looked.filter(({ run }) => machine || run.status === "failure")];
  // Those left aside are asked again once the forge answers.
  const paused = from.some(({ w }) => (state.paused[w.repo.host]?.until ?? 0) > now);
  const wantedKeys = wanted.map(({ w, run }) => jobsKey(w.repo, run)).join(" ");
  useEffect(() => {
    void ciWatch.showJobs(wanted.map(({ w, run }) => ({ repo: w.repo, run })));
    // The list through its keys: it is made again at each second.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantedKeys, paused]);

  const here = ({ w, run }: { w: WatchedRepo; run: CiRun }) => !machine || ranOn(state.jobs[jobsKey(w.repo, run)], machine);
  const shownFailures = failures.filter(here);
  const shownOthers = machine ? looked.filter(here) : others;
  const toRead = machine ? new Set(wanted.map(({ w, run }) => jobsKey(w.repo, run)).filter((key) => !state.jobs[key])).size : 0;

  const lines = (list: { w: WatchedRepo; run: CiRun }[]) => (
    <ul className="ci-runs">
      {list.map(({ w, run }) => (
        <RunLine key={jobsKey(w.repo, run)} w={w} run={run} jobs={state.jobs[jobsKey(w.repo, run)]} past={undefined} now={now} compact={compact} machines={machines} />
      ))}
    </ul>
  );
  return (
    <section aria-label={t("ci.finished")}>
      <div className="ci-finished-head">
        <h2 className="ci-sub">{t("ci.finished")}</h2>
        <select aria-label={t("ci.filterProject")} className="settings-select" value={project} onChange={(e) => setProject(e.target.value)}>
          <option value="">{t("ci.allProjects")}</option>
          {watched.map((w) => (
            <option key={w.key} value={w.key}>
              {w.board.name}
            </option>
          ))}
        </select>
        <select aria-label={t("ci.filterResult")} className="settings-select" value={result} onChange={(e) => setResult(e.target.value)}>
          <option value="">{t("ci.allResults")}</option>
          {RESULTS.map((r) => (
            <option key={r} value={r}>
              {t(`ci.result.${r}`)}
            </option>
          ))}
        </select>
      </div>
      {shownFailures.length > 0 && (
        <>
          <h3 className="ci-stage" title={t("ci.toFixTitle")}>
            {t("ci.toFix", { n: shownFailures.length })}
          </h3>
          {lines(shownFailures)}
          {shownOthers.length > 0 && <h3 className="ci-stage">{t(result ? "ci.older" : "ci.latest")}</h3>}
        </>
      )}
      {shownOthers.length > 0 ? lines(shownOthers.slice(0, limit)) : !shownFailures.length && <p className="muted">{t(machine ? "ci.noFinishedOnMachine" : result === "failure" ? "ci.noFailure" : "ci.noFinished")}</p>}
      {!machine && (!result || result === "failure") && settled.size > 0 && (
        <button className="link-btn muted ci-more" onClick={() => setResult("settled")} title={t("ci.settledTitle")}>
          {tn("ci.settled", settled.size)}
        </button>
      )}
      {shownOthers.length > limit && (
        <button className="btn-ghost small ci-more" onClick={() => setLimit(limit + MORE_FINISHED)}>
          {t("ci.more", { n: shownOthers.length - limit })}
        </button>
      )}
      {toRead > 0 && <p className="muted ci-more">{tn("ci.machineReading", toRead)}</p>}
      {machine && others.length > searched && (
        <button className="btn-ghost small ci-more" onClick={() => setSearched(searched + SEARCHED)}>
          {t("ci.machineOlder", { n: others.length - searched })}
        </button>
      )}
    </section>
  );
}

/**
 * One run: its project, where it is and since when; unfolded, its jobs. Compact (TOD-295),
 * all of it holds on one line until it is unfolded.
 */
function RunLine({ w, run, jobs, past, now, compact, machines }: { w: WatchedRepo; run: CiRun; jobs: CiJobs | undefined; past: PastRun[] | undefined; now: number; compact: boolean; machines: NamedMachine[] }) {
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(false);
  const going = isGoing(run.status);
  const cause = run.status === "failure" && jobs ? causeOf(jobs) : null;
  // No machine came: to be launched again, nothing broke.
  const shown: CiStatus = cause?.noMachine ? "canceled" : run.status;
  const toggle = () => {
    setOpen(!open);
    if (open || jobs || isOpen(run.status)) return;
    setUnread(false);
    void ciWatch.showJobs([{ repo: w.repo, run }], true).then(() => setUnread(!ciWatch.state.jobs[jobsKey(w.repo, run)]));
  };
  const progress = isOpen(run.status) && jobs ? progressOf(jobs) : undefined;
  const time = elapsed(run, now);
  const approval = jobs?.jobs.find((j) => j.status === "approval");
  const since = run.status === "approval" ? (approval?.queuedAt ?? run.createdAt) : run.createdAt;
  const current = progress?.now[0];
  // GitLab names every job from the start; GitHub, only those whose turn has come.
  const usual = jobs && past ? forecast(run, jobs, past, now, w.repo.forge === "gitlab") : null;
  const total = (progress?.total ?? 0) + (usual?.coming.length ?? 0);
  const review = run.review === null ? "" : `${w.repo.forge === "gitlab" ? "!" : "#"}${run.review}`;
  const broke = cause && (cause.noMachine ? t("ci.noMachine", { job: cause.job }) : t("ci.cause", { what: cause.step ? `${cause.job} › ${cause.step}` : cause.job }));
  const asks = approval && t(jobs?.approval?.mine ? "ci.approveMine" : "ci.approve", { job: approval.name, what: jobs?.approval?.environments.length ? ` (${jobs.approval.environments.join(", ")})` : "" });
  const on = [...new Set(machineIds(jobs).map((id) => machineName(id, machines)))];
  const spent = time === null ? (isOpen(run.status) ? t("ci.waitingFor", { time: clock(Math.max(0, now - Date.parse(since))) }) : "–") : clock(time);
  const bar = progress && total > 0 && (
    <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={progress.done} aria-label={t("ci.progress")}>
      <div className="progress-bar" style={{ width: `${(100 * progress.done) / total}%` }} />
    </div>
  );
  const line = compact && (
    <div className="ci-line">
      <button className="ci-line-fold link-btn" onClick={toggle} aria-expanded={open} title={[`${run.name} #${run.number}`, [run.ref, review].filter(Boolean).join(" · "), run.title].filter(Boolean).join("\n")}>
        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
        <StatusIcon status={shown} />
        <strong>{w.board.name}</strong>
        <span className="ci-line-name">
          {run.name} <span className="muted">#{run.number}</span>
        </span>
      </button>
      {asks || broke ? (
        <span className={`ci-line-why ${cause && !cause.noMachine ? "ci-cause" : "ci-late"}`} title={asks || broke || undefined}>
          {asks || broke}
        </span>
      ) : (
        bar && (
          <span className="ci-line-progress">
            {bar}
            <span className="ci-time">{Math.floor((100 * progress.done) / total)} %</span>
            <span className="ci-time muted">
              {progress.done}/{total}
            </span>
          </span>
        )
      )}
      {usual && (
        <span className={`ci-time ci-line-left ${usual.late ? "ci-late" : "muted"}`} title={usual.late ? t("ci.late") : t("ci.leftTitle")}>
          {t(usual.atLeast ? "ci.leftAtLeast" : "ci.left", { time: formatDuration(usual.left) })}
        </span>
      )}
      {on.length > 0 && (
        <span className="ci-line-machine muted" title={on.join("\n")}>
          {on[0]}
          {on.length > 1 && ` +${on.length - 1}`}
        </span>
      )}
      <span className="ci-time ci-line-time" title={!going && run.finishedAt ? spent : t("ci.startedAt", { date: formatDateTime(run.startedAt ?? run.createdAt) })}>
        {!going && run.finishedAt ? <span className="muted">{formatDateTime(run.finishedAt)}</span> : spent}
      </span>
      {run.url && (
        <button className="icon-btn" onClick={() => openExternal(run.url)} title={t("ci.open")}>
          ↗
        </button>
      )}
    </div>
  );
  if (line && !open) return <li className={`ci-run status-line status-${shown}`}>{line}</li>;
  return (
    <li className={`ci-run status-line status-${shown}`}>
      {line || (
        <div className="ci-run-head">
          <button className="ci-run-fold link-btn" onClick={toggle} aria-expanded={open} title={t(open ? "ci.fold" : "ci.unfold")}>
            <span aria-hidden="true">{open ? "▾" : "▸"}</span>
            <StatusIcon status={shown} />
            <strong>{w.board.name}</strong>
            <span>
              {run.name} <span className="muted">#{run.number}</span>
            </span>
          </button>
          <span className="ci-time" title={t("ci.startedAt", { date: formatDateTime(run.startedAt ?? run.createdAt) })}>
            {!going && run.finishedAt && <span className="muted">{formatDateTime(run.finishedAt)} · </span>}
            {spent}
          </span>
          {run.url && (
            <button className="icon-btn" onClick={() => openExternal(run.url)} title={t("ci.open")}>
              ↗
            </button>
          )}
        </div>
      )}
      <div className="ci-run-what">
        <span className="ci-ref">
          {run.ref}
          {review && ` · ${review}`}
        </span>
        <span className="muted ci-run-title">{run.title}</span>
        {on.length > 0 && (
          <span className="muted ci-run-machines" title={t("ci.machinesTitle")}>
            {on.join(", ")}
          </span>
        )}
      </div>
      {bar && !compact && (
        <div className="ci-progress">
          {bar}
          <span className="muted">{t("ci.jobsDone", { done: progress.done, total })}</span>
        </div>
      )}
      {going && jobs && (
        <p className="ci-left">
          {usual ? (
            <>
              <span title={t("ci.leftTitle")}>{t(usual.atLeast ? "ci.leftAtLeast" : "ci.left", { time: formatDuration(usual.left) })}</span>
              <span className="muted"> · {t("ci.usual", { time: formatDuration(usual.usual) })}</span>
              {usual.late && <strong className="ci-late"> · {t("ci.late")}</strong>}
            </>
          ) : (
            <span className="muted">{t("ci.noPast")}</span>
          )}
        </p>
      )}
      {approval && (
        <p className="ci-current ci-approve">
          <span>{asks}</span>
          {run.url && (
            <button className="btn-ghost small" onClick={() => openExternal(run.url)} title={t("ci.approveTitle")}>
              {t("ci.approveOpen")} ↗
            </button>
          )}
        </p>
      )}
      {cause && <p className={`ci-current ${cause.noMachine ? "ci-late" : "ci-cause"}`}>{broke}</p>}
      {current && (
        <p className="ci-current">
          {current.job}
          {current.step && <> › {current.step}</>}
          {progress.now.length > 1 && <span className="muted"> {tn("ci.others", progress.now.length - 1)}</span>}
        </p>
      )}
      {!current && !!progress?.queued && <p className="ci-current muted">{tn("ci.queued", progress.queued)}</p>}
      {!open && jobs && (isOpen(run.status) || run.status === "failure") && <JobStrip jobs={jobs} usual={usual} now={now} machines={machines} />}
      {open && (jobs ? <JobList jobs={jobs} usual={usual} now={now} machines={machines} /> : <p className="muted">{t(unread ? "ci.jobsUnread" : "ci.reading")}</p>)}
    </li>
  );
}

/** The jobs side by side, as Jenkins shows them (TOD-290): one box each; a click shows its steps under them. */
function JobStrip({ jobs, usual, now, machines }: { jobs: CiJobs; usual: Forecast | null; now: number; machines: NamedMachine[] }) {
  const [shown, setShown] = useState<string | null>(null);
  const chosen = jobs.jobs.find((j) => j.id === shown);
  if (!jobs.jobs.length) return null;
  const time = (job: CiJob) => {
    const spent = elapsed(job, now);
    if (spent !== null) return clock(spent);
    return (job.status === "waiting" || job.status === "approval") && job.queuedAt ? `⏳ ${clock(Math.max(0, now - Date.parse(job.queuedAt)))}` : "";
  };
  return (
    <>
      <div className="ci-strip">
        {byStage(jobs.jobs).map(({ stage, jobs: group }) => (
          <div key={stage ?? ""} className="ci-strip-stage">
            {stage && <span className="ci-stage">{stage}</span>}
            <ul>
              {group.map((job) => (
                <li key={job.id}>
                  <button className={`ci-box ci-box-${job.optional && job.status === "failure" ? "allowed" : job.status}`} aria-expanded={shown === job.id} onClick={() => setShown(shown === job.id ? null : job.id)} title={[job.name, whereOf(job, machines)].filter(Boolean).join(" · ")}>
                    <span className="ci-box-name">{job.name}</span>
                    <span className="ci-box-time">
                      <StatusIcon status={job.status} optional={job.optional} /> {time(job)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
        {!!usual?.coming.length && (
          <div className="ci-strip-stage">
            <ul>
              {usual.coming.map((job) => {
                const ms = usual.jobs[jobKey(job)]?.ms;
                return (
                  <li key={jobKey(job)}>
                    <span className="ci-box ci-box-coming" title={`${job.name} · ${t("ci.coming")}`}>
                      <span className="ci-box-name">{job.name}</span>
                      <span className="ci-box-time">{ms ? `~ ${clock(ms)}` : "–"}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
      {chosen && (
        <ul className="ci-jobs ci-strip-job">
          <JobLine key={chosen.id} job={chosen} usual={usual} now={now} machines={machines} unfolded />
        </ul>
      )}
    </>
  );
}

/** The jobs of a run, by stage on GitLab, then those expected from the last one. */
function JobList({ jobs, usual, now, machines }: { jobs: CiJobs; usual: Forecast | null; now: number; machines: NamedMachine[] }) {
  if (!jobs.jobs.length) return <p className="muted">{t("ci.noJobs")}</p>;
  return (
    <div className="ci-stages">
      {byStage(jobs.jobs).map(({ stage, jobs: group }) => (
        <div key={stage ?? ""}>
          {stage && <h3 className="ci-stage">{stage}</h3>}
          <ul className="ci-jobs">
            {group.map((job) => (
              <JobLine key={job.id} job={job} usual={usual} now={now} machines={machines} />
            ))}
          </ul>
        </div>
      ))}
      {!!usual?.coming.length && (
        <div>
          <h3 className="ci-stage" title={t("ci.comingTitle")}>
            {t("ci.coming")}
          </h3>
          <ul className="ci-jobs">
            {usual.coming.map((job) => (
              <li key={jobKey(job)} className="ci-job ci-step-waiting">
                <span className="ci-job-fold">
                  <StatusIcon status="waiting" />
                  <span className="ci-job-name">{job.name}</span>
                </span>
                <Usual ms={usual.jobs[jobKey(job)]?.ms} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {jobs.total > jobs.jobs.length && <p className="muted">{t("ci.moreJobs", { n: jobs.total - jobs.jobs.length })}</p>}
    </div>
  );
}

/** « ~ 6:40 »: what it usually takes. */
function Usual({ ms }: { ms: number | undefined }) {
  if (!ms) return null;
  return (
    <span className="ci-usual" title={t("ci.usualTitle")}>
      ~ {clock(ms)}
    </span>
  );
}

/** A wait for a machine worth showing beside the work. */
const LONG_WAIT_MS = 60_000;

/** « Mon PC », or what the job waits for. */
function whereOf(job: CiJob, machines: NamedMachine[]): string {
  if (job.machine) return machineName(job.machine.id, machines);
  const asked = waitsFor(job);
  return asked && t("ci.asks", { what: asked });
}

function JobLine({ job, usual: all, now, machines, unfolded }: { job: CiJob; usual: Forecast | null; now: number; machines: NamedMachine[]; unfolded?: boolean }) {
  const usual = all?.jobs[jobKey(job)];
  const waitedFor = job.startedAt && job.queuedAt ? Date.parse(job.startedAt) - Date.parse(job.queuedAt) : 0;
  const late = jobLate(job, usual, now);
  const where = whereOf(job, machines);
  // The one at work, and the one that broke, show their steps by themselves.
  const [chosen, setOpen] = useState<boolean | null>(null);
  const [whole, setWhole] = useState(false);
  const steps = whole ? job.steps : mainSteps(job.steps);
  const open = chosen ?? (unfolded || job.status === "running" || job.status === "failure");
  const time = elapsed(job, now);
  const waited = (job.status === "waiting" || job.status === "approval") && job.queuedAt ? Math.max(0, now - Date.parse(job.queuedAt)) : null;
  const name = (
    <>
      <StatusIcon status={job.status} optional={job.optional} />
      <span className="ci-job-name">{job.name}</span>
    </>
  );
  return (
    <li>
      <div className="ci-job">
        {job.steps.length > 0 ? (
          <button className="link-btn ci-job-fold" onClick={() => setOpen(!open)} aria-expanded={open}>
            <span aria-hidden="true">{open ? "▾" : "▸"}</span>
            {name}
          </button>
        ) : (
          <span className="ci-job-fold">{name}</span>
        )}
        {where && <span className="ci-job-machine muted">{where}</span>}
        {waitedFor >= LONG_WAIT_MS && (
          <span className="ci-time muted" title={t("ci.waitedTitle")}>
            {t("ci.waited", { time: clock(waitedFor) })}
          </span>
        )}
        <span className={`ci-time ${late ? "ci-late" : ""}`} title={late ? t("ci.late") : undefined}>
          {time !== null ? clock(time) : waited !== null ? <span className="muted">{t("ci.waitingFor", { time: clock(waited) })}</span> : ""}
        </span>
        {!isFinished(job.status) && <Usual ms={usual?.ms} />}
        {job.url && (
          <button className="icon-btn" onClick={() => openExternal(job.url)} title={t("ci.openJob")}>
            ↗
          </button>
        )}
      </div>
      {open && job.steps.length > 0 && (
        <ol className="ci-steps">
          {steps.map((step, i) => {
            const spent = elapsed(step, now);
            return (
              <li key={i} className={`ci-step-${step.status}`}>
                <StatusIcon status={step.status} />
                <span className="ci-job-name">{step.name}</span>
                <span className="ci-time">{spent === null ? "" : clock(spent)}</span>
                {!isFinished(step.status) && <Usual ms={usual?.steps[step.name]} />}
              </li>
            );
          })}
          {job.steps.length > steps.length && (
            <li>
              <button className="link-btn muted" onClick={() => setWhole(true)}>
                {tn("ci.ownSteps", job.steps.length - steps.length)}
              </button>
            </li>
          )}
        </ol>
      )}
    </li>
  );
}
