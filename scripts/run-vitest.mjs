/**
 * Run Vitest via the realpath'd binary so a Windows junctioned node_modules
 * does not load two Vitest instances ("No test suite found").
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const realEntry = fs.realpathSync(require.resolve("vitest/vitest.mjs"));
const realNodeModules = path.resolve(path.dirname(realEntry), "..");
const realPackageRoot = path.dirname(realNodeModules);
const projectRoot = process.cwd();

const args = process.argv.slice(2);
if (!args.includes("--root")) {
  args.push("--root", projectRoot);
}
if (!args.includes("--config")) {
  args.push("--config", path.join(projectRoot, "vitest.config.ts"));
}

const result = spawnSync(process.execPath, [realEntry, ...args], {
  // Vitest binary lives in the realpath'd package; keep cwd there to avoid dual Vitest copies.
  cwd: realPackageRoot,
  stdio: "inherit",
  env: process.env,
});

process.exit(result.status ?? 1);
