// The command's version, set when todoom.mjs is built (vite.cli.config.ts); "dev" from the sources.
declare const __TODOOM_VERSION__: string;
export const VERSION = typeof __TODOOM_VERSION__ === "string" ? __TODOOM_VERSION__ : "dev";
