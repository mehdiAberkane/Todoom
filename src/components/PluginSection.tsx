import { useEffect } from "react";
import type { Board } from "../types";
import { backend } from "../lib/backend";
import { locale, t, tn } from "../lib/i18n";
import { openExternal } from "../lib/open";
import { PLUGIN_FRESH_MS, readPlugin, usePlugins } from "../lib/pluginWatch";
import { reviewErrorText } from "../lib/reviewErrorText";
import { formatDateTime, formatDue } from "../lib/utils";
import { publishText } from "../lib/publishText";
import type { GitTag } from "../lib/reviews";
import { pluginKey, pluginUrl, publishProblems, type PluginInfo } from "../lib/wpPlugin";
import { Consent } from "./Consent";

const count = (n: number) => n.toLocaleString(locale());
/** The day of an ISO date. */
const formatDay = (iso: string) => formatDue(iso.slice(0, 10));

/** The board's WordPress.org plugin, in the PR/MR panel (TOD-336): what is online, and how it is used. */
export function PluginSection({ slug, board, tag, onEditRepo }: { slug: string; board: Board; tag?: GitTag; onEditRepo: () => void }) {
  const read = usePlugins()[slug];
  useEffect(() => void readPlugin(slug, PLUGIN_FRESH_MS), [slug]);
  const answer = (allowed: boolean) => backend.setForgeRepos([pluginKey(slug)], allowed).then(() => readPlugin(slug, 0)).catch(() => {});
  const error = read?.error;
  const asked = error?.code === "unapprovedrepo" || error?.code === "refusedrepo";
  return (
    <section className="reviews-section plugin-section" aria-label={t("plugin.title")}>
      <h4 className="reviews-sub">
        {t("plugin.title")}
        <button className="icon-btn" onClick={() => void readPlugin(slug, 0)} title={t("plugin.refresh")}>
          ⟳
        </button>
      </h4>
      <button className="reviews-repo link-btn" onClick={() => openExternal(pluginUrl(slug))} title={t("plugin.open")}>
        {read?.info?.name ?? slug}
      </button>
      {!read && <p className="muted">{t("plugin.reading")}</p>}
      {asked && (
        <Consent
          title={t(error.code === "unapprovedrepo" ? "plugin.ask" : "plugin.refused", { slug })}
          why={t("plugin.askWhy")}
          onAllow={() => void answer(true)}
          onRefuse={error.code === "unapprovedrepo" ? () => void answer(false) : undefined}
        />
      )}
      {error && !asked && <p className="reviews-error">{error.code === "notfound" ? t("plugin.notFound", { slug }) : reviewErrorText(error)}</p>}
      {error && !asked && read.info && <p className="hint">{t("plugin.old", { date: formatDateTime(new Date(read.at).toISOString()) })}</p>}
      {read?.info &&
        publishProblems(read.info, tag).map((p) => (
          <p className="plugin-warning" key={p.kind}>
            ⚠ {publishText(p)}
          </p>
        ))}
      {read?.info && <PluginFacts info={read.info} />}
      {read?.info?.repo && !board.repo && (
        <p className="hint">
          {t("plugin.repo", { repo: read.info.repo })}{" "}
          <button className="link-btn" onClick={onEditRepo}>
            {t("reviews.setRepo")}
          </button>
        </p>
      )}
    </section>
  );
}

function PluginFacts({ info }: { info: PluginInfo }) {
  const week = info.downloads.reduce((n, d) => n + d.count, 0);
  const older = info.versions.filter((v) => v.version !== info.version);
  const waiting = Math.max(0, info.support.topics - info.support.solved);
  return (
    <>
      <p className="plugin-version">
        <strong>{info.version}</strong> {info.updatedAt && <span className="muted">{t("plugin.since", { date: formatDay(info.updatedAt) })}</span>}
      </p>
      <dl className="plugin-facts">
        <dt>{t("plugin.installs")}</dt>
        <dd>{info.installs ? t("plugin.atLeast", { n: count(info.installs) }) : t("plugin.fewInstalls")}</dd>
        {info.downloads.length > 0 && (
          <>
            <dt>{t("plugin.downloads")}</dt>
            <dd title={info.downloads.map((d) => `${formatDay(d.day)} : ${count(d.count)}`).join("\n")}>{tn("plugin.week", info.downloads.length, { total: count(week) })}</dd>
          </>
        )}
        <dt>{t("plugin.rating")}</dt>
        <dd>{info.rating === null ? t("plugin.noRating") : tn("plugin.stars", info.ratings, { rating: info.rating.toLocaleString(locale()) })}</dd>
        <dt>{t("plugin.support")}</dt>
        <dd>{waiting ? tn("plugin.topics", waiting) : t("plugin.noTopic")}</dd>
        {info.tested && (
          <>
            <dt>{t("plugin.tested")}</dt>
            <dd>{info.tested}</dd>
          </>
        )}
      </dl>
      {info.changes && (
        <details>
          <summary>{t("plugin.changes", { version: info.version })}</summary>
          <p className="plugin-changes">{info.changes}</p>
        </details>
      )}
      {older.length > 0 && (
        <details>
          <summary>{tn("plugin.older", older.length)}</summary>
          <ul className="plugin-versions">
            {older.map((v) => (
              <li key={v.version}>
                {v.version} {v.date && <span className="muted">{formatDay(v.date)}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
