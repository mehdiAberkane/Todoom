// Before every test file: what a test deletes goes to a temporary local trash
// (TOD-260), never to this computer's real one, next to its snapshots.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TODOOM_TRASH_DIR = mkdtempSync(join(tmpdir(), "todoom-trash-"));
