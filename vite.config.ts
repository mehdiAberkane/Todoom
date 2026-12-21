import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { bundledPackages } from "./scripts/bundledPackages.mjs";
// @ts-expect-error type error without @types/node package
import process from "node:process";
// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
// The app's version, written in its presence file for the todoom command (TOD-263).
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

export default defineConfig(() => ({
  define: { __TODOOM_VERSION__: JSON.stringify(version) },
  // The packages put in the interface's files, for the Docker image's SBOM (TOD-209).
  plugins: [react(), bundledPackages("bundled-packages.cdx.json", "todoom-web")],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
