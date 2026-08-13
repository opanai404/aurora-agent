// ─────────────────────────────────────────────────────────────
// AURORA · test bootstrap
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

// Keep the suite hermetic: never attempt an OTLP export or open a
// ConsoleSpanExporter during tests. Individual tests opt back in when they
// exercise the tracer.
process.env.AURORA_TRACING_ENABLED = "false";
process.env.AURORA_CHECKPOINT_DIR = "";

// Small utility exposed to every test file.
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
