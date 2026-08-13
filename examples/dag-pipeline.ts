// ─────────────────────────────────────────────────────────────
// AURORA · example: offline DAG pipeline
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────
//
// Run:  bun run examples/dag-pipeline.ts
//
// A fan-out research pipeline with three agents, a local "lookup" tool, and a
// checkpointed run. Everything runs offline against the DeterministicLLM, so
// it is a faithful end-to-end walk of the scheduler, event bus, registry,
// agent tool-call loop, and checkpoint store.

import { Aurora, DeterministicLLM, GraphBuilder, type SchedulerEvent } from "../src/index.js";

const cyan = (text: string): string => `[36m${text}[0m`;
const dim = (text: string): string => `[90m${text}[0m`;

async function main(): Promise<void> {
  const aurora = Aurora.create({
    concurrency: 3,
    checkpointDir: ".aurora",
    tracing: { enabled: false }, // set AURORA_TRACING_ENABLED=true for spans
  });

  // 1. A tool the agents can call.
  aurora.registry.registerTool(
    {
      name: "lookup",
      description: "Resolve a key to its value in the demo store",
      inputSchema: {
        type: "object",
        properties: { key: { type: "string" } },
        required: ["key"],
      },
    },
    async (args) => ({ value: `demo-store[${String(args.key)}]` }),
  );

  // 2. Agents.
  const researcher = aurora.registerAgent(
    { id: "researcher", model: "deterministic/research", instructions: "Gather facts using tools." },
    new DeterministicLLM("deterministic/research"),
  );
  const analyst = aurora.registerAgent(
    { id: "analyst", model: "deterministic/analyze", instructions: "Analyze the gathered facts." },
    new DeterministicLLM("deterministic/analyze"),
  );
  aurora.registerAgent(
    { id: "reporter", model: "deterministic/report", instructions: "Write the final report." },
    new DeterministicLLM("deterministic/report"),
  );

  // 3. A fan-out DAG: research the two facts in parallel, then analyze, then report.
  const graph = new GraphBuilder()
    .addTask({
      id: "fact-1",
      name: "research fact 1",
      agent: "researcher",
      input: { prompt: 'call: lookup with: { "key": "northbound-latency" }' },
    })
    .addTask({
      id: "fact-2",
      name: "research fact 2",
      agent: "researcher",
      input: { prompt: 'call: lookup with: { "key": "error-budget" }' },
    })
    .addTask({
      id: "analysis",
      name: "analyze facts",
      agent: "analyst",
      input: { prompt: "compare the two facts" },
    })
    .addTask({
      id: "report",
      name: "write report",
      agent: "reporter",
      input: { prompt: "draft a one-paragraph report" },
    })
    .addEdges([
      ["fact-1", "analysis"],
      ["fact-2", "analysis"],
      ["analysis", "report"],
    ])
    .build();

  // 4. Stream events, as a dashboard or SSE gateway would.
  const started = Date.now();
  for await (const event of aurora.run(graph)) {
    log(event);
  }
  const wall = Date.now() - started;
  console.log(dim(`\nwall time: ${wall} ms — rerun with the same checkpoint dir to resume instantly.`));
  console.log(dim(`agents: ${researcher.id}, ${analyst.id}, reporter`));

  await aurora.shutdown();
}

function log(event: SchedulerEvent): void {
  switch (event.type) {
    case "run.started":
      console.log(cyan(`-> run ${event.runId} · ${event.taskCount} tasks`));
      break;
    case "task.started":
      console.log(dim(`  start  ${event.taskId} (attempt ${event.attempt})`));
      break;
    case "task.retrying":
      console.log(dim(`  retry  ${event.taskId} — ${event.error} (backoff ${event.backoffMs}ms)`));
      break;
    case "task.succeeded":
      console.log(cyan(`  ok  ${event.taskId} in ${event.durationMs}ms`));
      break;
    case "task.failed":
      console.error(`  !!  ${event.taskId}: ${event.error}`);
      break;
    case "task.skipped":
      console.log(dim(`  skip  ${event.taskId} — ${event.reason}`));
      break;
    case "run.finished":
      console.log(cyan(`* run finished · ${event.status} · ${event.durationMs}ms`));
      break;
  }
}

await main();
