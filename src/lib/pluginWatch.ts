// Follows the boards' WordPress.org plugins while Todoom runs (TOD-336): every 45 minutes,
// each one once allowed on this computer, and says when a new version is online. The last
// answer is kept when the site doesn't reply, and shared by the panel and « Mon travail ».
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { AppSettings, Board } from "../types";
import { eachAtOnce } from "./atOnce";
import { backend, isTauri, type Backend } from "./backend";
import { showInPopup } from "./popup";
import { reviewError, type ReviewError } from "./reviews";
import { notificationsOn } from "./notify";
import { announced, MAX_POPUPS, MAX_WATCHED, reviewNotifySettings, type PrNotice } from "./reviewWatch";
import { askPlugin, compareVersions, parsePlugin, pluginKey, pluginUrl, type PluginInfo, type PluginTopic } from "./wpPlugin";

export const PLUGIN_WATCH_MS = 45 * 60_000;
/** An answer this recent is shown as it is when the panel opens. */
export const PLUGIN_FRESH_MS = 10 * 60_000;

/** The last answer; `error`: why the latest look failed, `info` being then the one before. */
export interface PluginRead {
  at: number;
  info: PluginInfo | null;
  error: ReviewError | null;
}

let reads: Record<string, PluginRead> = {};
const running = new Map<string, Promise<PluginRead>>();
const listeners = new Set<() => void>();

/** Every plugin read since Todoom started, by its name. */
export const usePlugins = () =>
  useSyncExternalStore(
    (changed) => {
      listeners.add(changed);
      return () => void listeners.delete(changed);
    },
    () => reads,
  );

export const forgetPlugins = () => void (reads = {});

/** Asks about a plugin, unless it was less than `maxAge` ago (an error is always asked again). */
export function readPlugin(slug: string, maxAge: number, from: Pick<Backend, "readPlugin"> = backend): Promise<PluginRead> {
  const last = reads[slug];
  if (last && !last.error && Date.now() - last.at < maxAge) return Promise.resolve(last);
  const already = running.get(slug);
  if (already) return already;
  const asked = (async () => {
    let read: PluginRead;
    try {
      read = { at: Date.now(), info: await askPlugin(slug, from.readPlugin), error: null };
    } catch (e) {
      const error = reviewError(e);
      // Refused here: nothing of it is shown any more.
      const gone = error.code === "refusedrepo" || error.code === "unapprovedrepo";
      read = { at: gone ? Date.now() : (reads[slug]?.at ?? Date.now()), info: gone ? null : (reads[slug]?.info ?? null), error };
    }
    reads = { ...reads, [slug]: read };
    running.delete(slug);
    listeners.forEach((changed) => changed());
    return read;
  })();
  running.set(slug, asked);
  return asked;
}

/** The plugins the boards name, each once, from the boards not in the trash. */
export const boardPlugins = (boards: Board[]): string[] => [...new Set(boards.filter((b) => !b.archivedAt).flatMap((b) => parsePlugin(b.plugin) ?? []))];

/** Those to read: allowed on this computer. */
export const watchedPlugins = (boards: Board[], choices: Record<string, boolean>): string[] =>
  boardPlugins(boards)
    .filter((slug) => choices[pluginKey(slug)] === true)
    .slice(0, MAX_WATCHED);

/**
 * The plugins whose online version is later than the one last seen, and what is seen now.
 * The first look only notes it; a version put back to an older one is no news either.
 */
export function newVersions(seen: Record<string, string>, infos: PluginInfo[]): { fresh: PluginInfo[]; seen: Record<string, string> } {
  const fresh = infos.filter((i) => seen[i.slug] !== undefined && compareVersions(i.version, seen[i.slug]) > 0);
  return { fresh, seen: { ...seen, ...Object.fromEntries(infos.map((i) => [i.slug, i.version])) } };
}

/** What was seen of each forum (« <slug> questions », « <slug> reviews »): its latest date, and the topics known. */
export type SeenTopics = Record<string, { since: string; urls: string[] }>;
/** A topic may be held by the moderators a while, then come with its own date. */
const LATE_MS = 7 * 86_400_000;

/** The topics that came since the last look, each said once. The first look only notes them, and an old one brought back is no news. */
export function newTopics(seen: SeenTopics, infos: PluginInfo[], now = new Date()): { fresh: { info: PluginInfo; kind: "questions" | "reviews"; topic: PluginTopic }[]; seen: SeenTopics } {
  const next = { ...seen };
  const fresh: { info: PluginInfo; kind: "questions" | "reviews"; topic: PluginTopic }[] = [];
  for (const info of infos) {
    for (const kind of ["questions", "reviews"] as const) {
      const topics = info[kind];
      if (!topics) continue;
      const key = `${info.slug} ${kind}`;
      const before = seen[key];
      if (before) {
        const from = new Date(Date.parse(before.since) - LATE_MS).toISOString();
        for (const topic of topics) if (topic.date && topic.date > from && !before.urls.includes(topic.url)) fresh.push({ info, kind, topic });
      }
      const dates = topics.flatMap((x) => x.date ?? []);
      next[key] = {
        since: [before?.since ?? now.toISOString(), ...dates].sort().pop()!,
        urls: [...new Set([...topics.map((x) => x.url), ...(before?.urls ?? [])])].slice(0, 100),
      };
    }
  }
  return { fresh, seen: next };
}

/** The popup's notices of new topics, when the user asked for them: three at most, then how many more. */
export function topicNotices(fresh: ReturnType<typeof newTopics>["fresh"], settings: AppSettings, stamp: string): PrNotice[] {
  const wanted = reviewNotifySettings(settings);
  if (!notificationsOn(settings) || !wanted.enabled || !wanted.pluginTopics) return [];
  const shown = fresh.slice(0, fresh.length > MAX_POPUPS ? MAX_POPUPS - 1 : MAX_POPUPS);
  const notices: PrNotice[] = shown.map(({ info, kind, topic }, n) => ({
    id: `topic-${stamp}-${n}`,
    kind: kind === "reviews" ? "pluginReview" : "pluginQuestion",
    repo: `WordPress.org · ${info.name}`,
    number: topic.stars === null ? "" : `${topic.stars}/5`,
    title: topic.title,
    author: topic.author,
    url: topic.url,
    card: null,
  }));
  const more = fresh.length - shown.length;
  return more ? [...notices, { id: `topic-${stamp}-more`, kind: "more", repo: "", number: "", title: "", author: "", url: "", card: null, count: more }] : notices;
}

/** The popup's notices, as the settings of the releases let them through. */
export function pluginNotices(fresh: PluginInfo[], settings: AppSettings, stamp: string): PrNotice[] {
  return fresh.flatMap((i, n) => {
    const at = i.updatedAt ?? "";
    const url = pluginUrl(i.slug);
    return announced([{ kind: "releasePublished", release: { tag: i.version, state: "success", url, startedAt: at, updatedAt: at } }], settings).map(() => ({
      id: `plugin-${stamp}-${n}`,
      kind: "releasePublished" as const,
      repo: `WordPress.org · ${i.name}`,
      number: i.version,
      title: "",
      author: "",
      url,
      card: null,
    }));
  });
}

// The version last seen of each, on this computer only (not in Drive).
const TOPICS_KEY = "todoom-plugin-topics";
function readSeenTopics(): SeenTopics {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(TOPICS_KEY) ?? "{}");
    if (!raw || typeof raw !== "object") return {};
    return Object.fromEntries(Object.entries(raw as SeenTopics).filter(([, v]) => v && !Number.isNaN(Date.parse(v.since)) && Array.isArray(v.urls)));
  } catch {
    return {};
  }
}
const SEEN_KEY = "todoom-plugin-seen";
function readSeen(): Record<string, string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}");
    return raw && typeof raw === "object" ? Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === "string")) : {};
  } catch {
    return {};
  }
}

export function usePluginWatch(ready: boolean, boards: Board[], settings: AppSettings) {
  const latest = useRef({ boards, settings });
  latest.current = { boards, settings };
  const names = boardPlugins(boards).join(" ");
  useEffect(() => {
    if (!ready || !names || backend.kind === "http") return;
    let stopped = false;
    let lastLook = 0;
    const look = async () => {
      lastLook = Date.now();
      const choices = (await backend.forgeRepos().catch(() => null)) ?? {};
      const infos: PluginInfo[] = [];
      await eachAtOnce(watchedPlugins(latest.current.boards, choices), 2, async (slug) => {
        const { info, error } = await readPlugin(slug, PLUGIN_FRESH_MS);
        if (info && !error) infos.push(info);
      });
      if (stopped || !infos.length) return;
      const found = newVersions(readSeen(), infos);
      const topics = newTopics(readSeenTopics(), infos);
      try {
        localStorage.setItem(SEEN_KEY, JSON.stringify(found.seen));
        localStorage.setItem(TOPICS_KEY, JSON.stringify(topics.seen));
      } catch {
        return; // Not noted: it would be said again at each look.
      }
      const stamp = Date.now().toString(36);
      const notices = [...pluginNotices(found.fresh, latest.current.settings, stamp), ...topicNotices(topics.fresh, latest.current.settings, stamp)];
      if (isTauri && notices.length) await showInPopup(notices);
    };
    void look();
    const timer = window.setInterval(() => void look(), PLUGIN_WATCH_MS);
    // The timers of a computer asleep wait with it: on coming back, a look if one is due.
    const onBack = () => Date.now() - lastLook >= PLUGIN_WATCH_MS && void look();
    window.addEventListener("focus", onBack);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onBack);
    };
  }, [ready, names]);
}
