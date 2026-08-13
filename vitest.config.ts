// ─────────────────────────────────────────────────────────────
// AURORA · vitest configuration
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    setupFiles: ["./tests/setup.ts"],
    environment: "node",
    testTimeout: 15_000,
    hookTimeout: 15_000,
    sequence: {
      // Deterministic, per-file isolation: a checkpoint test cannot leak
      // task counts into a scheduler test.
      concurrent: false,
    },
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: ["src/**/*.ts"],
      thresholds: {
        lines: 70,
        statements: 70,
        functions: 60,
      },
    },
  },
});
