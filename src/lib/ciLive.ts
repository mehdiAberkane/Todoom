// The CI the page shows (TOD-285): asked through the application, its past runs kept in the
// window's own storage, on this computer.
import { backend } from "./backend";
import { CiWatch } from "./ciWatch";
import { localGet, localSet } from "./utils";

const PAST_KEY = "todoom-ci-past";

export const ciWatch = new CiWatch(backend, { load: () => localGet(PAST_KEY), save: (text) => localSet(PAST_KEY, text) });
