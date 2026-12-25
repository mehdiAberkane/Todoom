import { t } from "./i18n";
import type { ReviewError } from "./reviews";

/** Why a repository wasn't read, and what to do about it. */
export function reviewErrorText(error: ReviewError): string {
  switch (error.code) {
    case "missing":
    case "auth":
      return t(`reviews.err.${error.code}`, { tool: error.tool });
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
