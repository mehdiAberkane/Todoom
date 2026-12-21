// Before every test file: the local trash (TOD-260) and the snapshots of the tests go
// to a temporary folder, never to this computer's real ones. A test repairing a fake
// folder used to leave its snapshot among the user's (TOD-259).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import "./src/lib/allTexts";

process.env.TODOOM_TRASH_DIR = mkdtempSync(join(tmpdir(), "todoom-trash-"));
process.env.TODOOM_SNAPSHOT_DIR = join(process.env.TODOOM_TRASH_DIR, "..", `${basename(process.env.TODOOM_TRASH_DIR)}-snapshots`);
// Nor this computer's approvals for the Python agent (TOD-261).
process.env.TODOOM_APPROVALS_FILE = join(process.env.TODOOM_TRASH_DIR, "..", `${basename(process.env.TODOOM_TRASH_DIR)}-agent-approvals.json`);
