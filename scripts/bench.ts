// ─────────────────────────────────────────────────────────────
// AURORA · micro-benchmark harness
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────
//
//   bun run scripts/bench.ts
//
// Micro-benchmarks backing the README table. Numbers are single-run wall-clock
// measurements on this machine — not a formal spec benchmark.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { GraphBuilder } from "../src/graph/graph.js";
import { Scheduler } from "../src/graph/scheduler.js";
import { EventBus } from "../src/events/bus.js";
import { ToolRegistry } from "../src/mcp/registry.js";
import { CheckpointStore, snapshotRun } from "../src/checkpoint/checkpoint.js";
import { newRunId, type SchedulerEvent, type TaskResult } from "../src/types.js";
import { collect } from "../src/stream/stream.js";

function chainGraph(size: number) {
  const builder = new GraphBuilder();
  for (let i = 0; i < size; i++) builder.addTask({ id: `n${i}`, name: `n${i}` });
  for (let i = 0; i < size - 1; i++) builder.addDependency(`n${i}`, `n${i + 1}`);
  return builder.build();
}

function diamondGraph(nodes: number) {
  const width = nodes - 2;
  const builder = new GraphBuilder().addTask({ id: "head", name: "head" }).addTask({ id: "tail", name: "tail" });
  for (let i = 0; i < width; i++) {
    builder
      .addTask({ id: `m${i}`, name: `m${i}` })
      .addDependency("head", `m${i}`)
      .addDependency(`m${i}`, "tail");
  }
  return builder.build();
}

const row = (name: string, ms: number): void =>
  console.log(`  ${name.padEnd(54)} ${ms.toFixed(1).padStart(9)} ms`);

async function run(): Promise<void> {
  console.log("AURORA micro-benchmarks (bun 1.2, wall clock)\n");

  // DAG throughput — chain of 200 tasks, concurrency 16.
  let t0 = performance.now();
  for (let i = 0; i < 10; i++) {
    const scheduler = new Scheduler({ concurrency: 16, executor: async () => "x" });
    await collect(scheduler.run(chainGraph(200)));
  }
  row("chain-200 (10 runs, concurrency 16)", performance.now() - t0);

  // Diamond DAG — 1,000 nodes, concurrency 8.
  const diamond = diamondGraph(1000);
  t0 = performance.now();
  const scheduler = new Scheduler({ concurrency: 8, executor: async () => "x" });
  await collect(scheduler.run(diamond));
  row("diamond-1000 (concurrency 8)", performance.now() - t0);

  // EventBus publish — 32 listeners, 1M events.
  const bus = new EventBus<SchedulerEvent>();
  for (let i = 0; i < 32; i++) bus.subscribe("*", () => {});
  const event: SchedulerEvent = { type: "task.started", runId: "bench", taskId: "a", attempt: 1 };
  bus.publish(event); // warmup
  t0 = performance.now();
  const publishes = 1_000_000;
  for (let i = 0; i < publishes; i++) bus.publish(event);
  row(`EventBus publish (${publishes} events, 32 listeners)`, performance.now() - t0);

  // Validated local tool dispatch.
  const registry = new ToolRegistry();
  registry.registerTool(
    {
      name: "echo",
      description: "echo",
      inputSchema: { type: "object", properties: { text: { type: "string" } } },
    },
    async () => "x",
  );
  t0 = performance.now();
  const calls = 50_000;
  for (let i = 0; i < calls; i++) await registry.invoke("echo", { text: "x" });
  row(`ToolRegistry invoke (${calls} calls)`, performance.now() - t0);

  // Checkpoint save — 5,000 task results, 20 saves.
  const dir = await mkdtemp(join(tmpdir(), "aurora-bench-"));
  try {
    const store = new CheckpointStore(dir);
    const runId = newRunId();
    const graph = chainGraph(200);
    const results = new Map<string, TaskResult>();
    for (let i = 0; i < 5000; i++) {
      results.set(`r${i}`, { id: `r${i}`, status: "succeeded", attempts: 1, output: "x" });
    }
    const snapshot = () => snapshotRun(runId, graph, results);
    await store.save(runId, snapshot()); // warmup
    t0 = performance.now();
    for (let i = 0; i < 20; i++) await store.save(runId, snapshot());
    row("CheckpointStore.save 5,000 results (20 saves)", performance.now() - t0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  console.log("\nValues are illustrative micro-benchmarks; run them on your own hardware before quoting them.");
}

await run();
