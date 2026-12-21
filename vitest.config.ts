// Tests: the Vite config plus coverage of the logic (src/lib, the todoom
// command). `npm run test:coverage` fails when coverage drops below the
// thresholds, about 4 points under the level measured in December 2026 (TOD-240:
// they were 14 to 18 points under, a large drop passed): a drop of 5 points
// fails. Raise them as tests are added, never lower them. The files at the heart
// of the data have their own floor, so that a drop there isn't hidden by the rest.
import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config";

export default defineConfig((env) =>
  mergeConfig(viteConfig(env), {
    test: {
      setupFiles: ["./vitest.setup.ts"],
      coverage: {
        provider: "v8",
        include: ["src/lib/**", "cli/**", "server/**"],
        exclude: ["**/*.test.ts"],
        reporter: ["text-summary", "html"],
        thresholds: {
          statements: 72,
          branches: 71,
          functions: 72,
          lines: 72,
          // The write queue, out of useTodoom (TOD-240).
          "src/lib/writeQueue.ts": { statements: 92, branches: 85, functions: 95, lines: 92 },
          // useTodoom itself needs React to run: what is left of it is tested in parts (store.test.ts).
          "src/lib/store.ts": { statements: 12, branches: 14, functions: 9, lines: 11 },
          "cli/{store.ts,store/**}": { statements: 89, branches: 79, functions: 91, lines: 93 },
          "cli/mcp.ts": { statements: 58, branches: 49, functions: 36, lines: 66 },
          "server/files.ts": { statements: 83, branches: 75, functions: 90, lines: 91 },
        },
      },
    },
  }),
);
