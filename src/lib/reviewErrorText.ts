import { t } from "./i18n";
import type { ReviewError } from "./reviews";
import { formatDuration } from "./timeline";

/** The forge refuses for a while; `ms`: how long, when it is known. */
export function limitedText(tool: "gh" | "glab", ms: number | null): string {
  const site = tool === "gh" ? "GitHub" : "GitLab";
  if (ms === null) return t("reviews.err.limited", { site });
  return t("reviews.err.limitedFor", { site, time: ms < 120_000 ? `${Math.max(1, Math.ceil(ms / 1000))} s` : formatDuration(ms) });
}

/** Why a repository wasn't read, and what to do about it. */
export function reviewErrorText(error: ReviewError): string {
  switch (error.code) {
    case "missing":
    case "auth":
      return t(`reviews.err.${error.code}`, { tool: error.tool });
    case "limited":
      return limitedText(error.tool, error.seconds === null ? null : error.seconds * 1000);
    case "failed":
      return t("reviews.err.failed", { message: error.message });
    case "unapproved":
    case "refused":
      return t("reviews.host.refused", { host: error.host });
    case "unapprovedrepo":
    case "refusedrepo":
      return t("reviews.repo.refused", { repo: error.repo });
    default:
      return t(`reviews.err.${error.code}`);
  }
}
