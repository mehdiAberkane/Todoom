import { t } from "./i18n";
import type { PublishProblem } from "./wpPlugin";

/** What was forgotten while publishing a version, in a sentence (TOD-337). */
export function publishText(problem: PublishProblem): string {
  const { kind, ...names } = problem;
  return t(`plugin.publish.${kind}`, names as Record<string, string>);
}
