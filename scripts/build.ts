// ─────────────────────────────────────────────────────────────
// AURORA · build script (Bun.build bundle + type declarations)
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────
//
//   bun run scripts/build.ts
//
// Produces dist/index.js (ESM, Bun-targeted, split into shared chunks) plus
// dist/index.d.ts from tsconfig.build.json. No transpile step beyond Bun's
// bundler, matching the zero-config Bun workflow.

import { $ } from "bun";

const result = await Bun.build({
  entrypoints: ["src/index.ts"],
  outdir: "dist",
  target: "bun",
  format: "esm",
  splitting: true,
  sourcemap: "external",
  minify: false,
});

if (result.logs.some((log) => log.level === "error")) {
  for (const log of result.logs) console.error(`[build] ${log.message}`);
  process.exit(1);
}

// Emit .d.ts declarations for package consumers.
await $`bunx tsc -p tsconfig.build.json`.quiet();

console.log(`built ${result.outputs.length} output(s) in dist/ (ESM bundle + .d.ts declarations)`);
