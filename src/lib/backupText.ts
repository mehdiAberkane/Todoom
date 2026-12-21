// What the state of the backups says in words (TOD-259): the sidebar and « Folder health ».
import type { SnapshotHealth } from "./snapshots";
import { t } from "./i18n";
import { formatDateTime } from "./utils";

export function backupText(h: SnapshotHealth): string {
  const last = h.last ? t("backups.last", { date: formatDateTime(h.last.at) }) : t("backups.none");
  const parts = [`${last}.`];
  if (h.stale) parts.push(t("backups.stale"));
  if (h.problem) parts.push(t("backups.problem", { error: h.problem.replace(/[.\s]+$/, "") }));
  return parts.join(" ");
}
