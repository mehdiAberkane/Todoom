import { useCallback, useEffect, useState } from "react";
import type { Board } from "../types";
import { backend } from "../lib/backend";
import { t } from "../lib/i18n";
import { boardPlugins } from "../lib/pluginWatch";
import { boardRepos, MAX_WATCHED } from "../lib/reviewWatch";
import { boardSvn, svnKey } from "../lib/svn";
import { pluginKey } from "../lib/wpPlugin";

/**
 * The repositories the boards name, and whether this computer reads their PR/MR
 * (TOD-244): with the user's own account, so each one is asked once. All at once here.
 */
export function RepoAccess({ boards, onChange }: { boards: Board[]; onChange?: () => void }) {
  const [choices, setChoices] = useState<Record<string, boolean> | null>(null);
  const read = useCallback(() => {
    backend.forgeRepos().then((c) => setChoices(c ?? {}), () => {});
  }, []);
  useEffect(read, [read]);
  const repos = [
    ...boardRepos(boards).map((r) => ({ key: r.key, name: `${r.repo.host}/${r.repo.path}` })),
    ...boardPlugins(boards).map((slug) => ({ key: pluginKey(slug), name: `wordpress.org/plugins/${slug}` })),
    // A plugin's own is allowed with the plugin.
    ...[...new Map(boards.flatMap((b) => (b.archivedAt || !b.svn ? [] : (boardSvn(b) ?? []))).map((r) => [svnKey(r), `${r.host}/${r.path}`]))].filter(([key]) => key.startsWith("svn:")).map(([key, name]) => ({ key, name })),
  ];
  if (!choices || !repos.length) return null;
  const answer = (keys: string[], allowed: boolean) => backend.setForgeRepos(keys, allowed).then(read, read).then(onChange);
  const waiting = repos.filter((r) => !(r.key in choices)).map((r) => r.key);
  return (
    <div className="repo-access">
      <h4 className="reviews-sub">{t("reviews.repo.list")}</h4>
      <p className="hint">{t("reviews.repo.why", { max: MAX_WATCHED })}</p>
      {waiting.length > 0 && (
        <button className="btn-ghost small" onClick={() => answer(waiting, true)}>
          {t("reviews.repo.allowAll", { n: waiting.length })}
        </button>
      )}
      {repos.map((r) => (
        <label key={r.key} className="settings-check">
          <input type="checkbox" checked={choices[r.key] === true} onChange={(e) => answer([r.key], e.target.checked)} />
          {r.name} {!(r.key in choices) && <span className="muted">· {t("reviews.repo.waiting")}</span>}
        </label>
      ))}
    </div>
  );
}
