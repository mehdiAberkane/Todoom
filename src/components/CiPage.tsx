import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { Board } from "../types";
import { backend } from "../lib/backend";
import { byStage, clock, elapsed, isFinished, isGoing, progressOf, type CiJob, type CiJobs, type CiRun, type CiStatus } from "../lib/ci";
import { forecast, jobKey, jobLate, type Forecast, type PastRun } from "../lib/ciPast";
import { ciWatch, jobsKey } from "../lib/ciWatch";
import { t, tn } from "../lib/i18n";
import { openExternal } from "../lib/open";
import { hostAllowed } from "../lib/reviews";
import { boardRepos, watchedRepos, type WatchedRepo } from "../lib/reviewWatch";
import { formatDuration } from "../lib/timeline";
import { formatDateTime } from "../lib/utils";
import { RepoAccess } from "./RepoAccess";
import { Consent, ReviewErrorText } from "./ReviewsPanel";
import { Spinner } from "./ui";

/**
 * « CI/CD » (TOD-285): what runs right now in the repositories of every board, as Jenkins
 * shows it: where each one is, its jobs and their steps, the time spent. Read through gh or
 * glab (ciWatch.ts), only while the page is shown.
 */
export function CiPage({ boards }: { boards: Board[] }) {
  const state = useSyncExternalStore(
    useCallback((changed) => ciWatch.onChange(changed), []),
    () => ciWatch.state,
  );
  const [now, setNow] = useState(Date.now);
  const [access, setAccess] = useState<{ hosts: Record<string, boolean>; repos: Record<string, boolean> } | null>(null);
  const [reading, setReading] = useState(false);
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

  const refresh = async () => {
    setReading(true);
    await ciWatch.look(watched.map((w) => w.repo), true);
    setReading(false);
  };

  const going = watched
    .flatMap((w) => (state.repos[w.key]?.runs ?? []).filter((r) => isGoing(r.status)).map((run) => ({ w, run })))
    .sort((a, b) => Number(b.run.status === "running") - Number(a.run.status === "running") || a.run.createdAt.localeCompare(b.run.createdAt));
  const failed = watched.filter((w) => state.repos[w.key]?.error);
  const unread = watched.filter((w) => !state.repos[w.key]).length;
  const unasked = access ? named.filter((w) => !(w.key in access.repos)) : [];
  // A server of one's own is asked by itself, once one of its repositories is allowed.
  const hosts = access ? [...new Set(named.filter((w) => access.repos[w.key] && !hostAllowed(w.repo, access.hosts)).map((w) => w.repo.host))].filter((h) => !(h in access.hosts)) : [];
  const answerHost = (host: string, allowed: boolean) => void backend.setForgeHost(host, allowed).then(readAccess).catch(() => {});

  return (
    <div className="metrics ci-page">
      <header className="metrics-head">
        <h1>{t("ci.title")}</h1>
        {watched.length > 0 && (
          <button className="btn-ghost small" onClick={() => void refresh()} disabled={reading} title={t("ci.refreshTitle")}>
            {reading ? "…" : "⟳"} {t("ci.refresh")}
          </button>
        )}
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

      {watched.length > 0 && (
        <section aria-label={t("ci.going")}>
          <h2 className="ci-sub">{t("ci.going")}</h2>
          {going.length > 0 ? (
            <ul className="ci-runs">
              {going.map(({ w, run }) => (
                <RunLine key={jobsKey(w.repo, run)} w={w} run={run} jobs={state.jobs[jobsKey(w.repo, run)]} past={state.past[w.key]} now={now} />
              ))}
            </ul>
          ) : (
            <p className="muted">{unread ? t("ci.reading") : t("ci.nothing")}</p>
          )}
        </section>
      )}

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

const ICON: Record<CiStatus, string> = { running: "", waiting: "◌", success: "✓", failure: "✕", canceled: "⊘", skipped: "–", manual: "▷" };

/** A state's icon, with its name for a screen reader and on hover. */
function StatusIcon({ status, optional }: { status: CiStatus; optional?: boolean }) {
  const name = optional && status === "failure" ? t("ci.status.allowed") : t(`ci.status.${status}`);
  return (
    <span className={`ci ci-${optional && status === "failure" ? "allowed" : status}`} role="img" aria-label={name} title={name}>
      {status === "running" ? <Spinner /> : ICON[status]}
    </span>
  );
}

/** One run: its project, where it is and since when; unfolded, its jobs. */
function RunLine({ w, run, jobs, past, now }: { w: WatchedRepo; run: CiRun; jobs: CiJobs | undefined; past: PastRun[] | undefined; now: number }) {
  const [open, setOpen] = useState(false);
  const progress = jobs && progressOf(jobs);
  const time = elapsed(run, now);
  const current = progress?.now[0];
  // GitLab names every job from the start; GitHub, only those whose turn has come.
  const usual = jobs && past ? forecast(run, jobs, past, now, w.repo.forge === "gitlab") : null;
  const total = (progress?.total ?? 0) + (usual?.coming.length ?? 0);
  return (
    <li className={`ci-run status-line status-${run.status}`}>
      <div className="ci-run-head">
        <button className="ci-run-fold link-btn" onClick={() => setOpen(!open)} aria-expanded={open} title={t(open ? "ci.fold" : "ci.unfold")}>
          <span aria-hidden="true">{open ? "▾" : "▸"}</span>
          <StatusIcon status={run.status} />
          <strong>{w.board.name}</strong>
          <span>
            {run.name} <span className="muted">#{run.number}</span>
          </span>
        </button>
        <span className="ci-time" title={t("ci.startedAt", { date: formatDateTime(run.startedAt ?? run.createdAt) })}>
          {time === null ? t("ci.waitingFor", { time: clock(Math.max(0, now - Date.parse(run.createdAt))) }) : clock(time)}
        </span>
        {run.url && (
          <button className="icon-btn" onClick={() => openExternal(run.url)} title={t("ci.open")}>
            ↗
          </button>
        )}
      </div>
      <div className="ci-run-what">
        <span className="ci-ref">
          {run.ref}
          {run.review !== null && ` · ${w.repo.forge === "gitlab" ? "!" : "#"}${run.review}`}
        </span>
        <span className="muted ci-run-title">{run.title}</span>
      </div>
      {progress && total > 0 && (
        <div className="ci-progress">
          <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={progress.done} aria-label={t("ci.progress")}>
            <div className="progress-bar" style={{ width: `${(100 * progress.done) / total}%` }} />
          </div>
          <span className="muted">{t("ci.jobsDone", { done: progress.done, total })}</span>
        </div>
      )}
      {jobs && (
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
      {current && (
        <p className="ci-current">
          {current.job}
          {current.step && <> › {current.step}</>}
          {progress.now.length > 1 && <span className="muted"> {tn("ci.others", progress.now.length - 1)}</span>}
        </p>
      )}
      {!current && !!progress?.queued && <p className="ci-current muted">{tn("ci.queued", progress.queued)}</p>}
      {open && (jobs ? <JobList jobs={jobs} usual={usual} now={now} /> : <p className="muted">{t("ci.reading")}</p>)}
    </li>
  );
}

/** The jobs of a run, by stage on GitLab, then those expected from the last one. */
function JobList({ jobs, usual, now }: { jobs: CiJobs; usual: Forecast | null; now: number }) {
  if (!jobs.jobs.length) return <p className="muted">{t("ci.noJobs")}</p>;
  return (
    <div className="ci-stages">
      {byStage(jobs.jobs).map(({ stage, jobs: group }) => (
        <div key={stage ?? ""}>
          {stage && <h3 className="ci-stage">{stage}</h3>}
          <ul className="ci-jobs">
            {group.map((job) => (
              <JobLine key={job.id} job={job} usual={usual} now={now} />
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

function JobLine({ job, usual: all, now }: { job: CiJob; usual: Forecast | null; now: number }) {
  const usual = all?.jobs[jobKey(job)];
  const waitedFor = job.startedAt && job.queuedAt ? Date.parse(job.startedAt) - Date.parse(job.queuedAt) : 0;
  const late = jobLate(job, usual, now);
  // The one at work, and the one that broke, show their steps by themselves.
  const [chosen, setOpen] = useState<boolean | null>(null);
  const open = chosen ?? (job.status === "running" || job.status === "failure");
  const time = elapsed(job, now);
  const waited = job.status === "waiting" && job.queuedAt ? Math.max(0, now - Date.parse(job.queuedAt)) : null;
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
          {job.steps.map((step, i) => {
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
        </ol>
      )}
    </li>
  );
}
