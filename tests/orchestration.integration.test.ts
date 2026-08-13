// ─────────────────────────────────────────────────────────────
// AURORA · end-to-end orchestration test
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import { describe, expect, it } from "vitest";
import { Aurora } from "../src/index.js";
import { GraphBuilder } from "../src/graph/graph.js";
import { DeterministicLLM } from "../src/agents/deterministic.js";
import type { AgentEvent, SchedulerEvent } from "../src/types.js";
import { collect } from "../src/stream/stream.js";

describe("Aurora end to end", () => {
  it("runs a DAG of agents against local tools and streams events", async () => {
    // Tracing off keeps the suite hermetic.
    const aurora = Aurora.create({ tracing: { enabled: false } });

    // A local tool the "planner" agent can call.
    aurora.registry.registerTool(
      {
        name: "lookup",
        description: "Resolve a key to a value",
        inputSchema: {
          type: "object",
          properties: { key: { type: "string" } },
          required: ["key"],
        },
      },
      async (args) => ({ value: `value-of-${args.key}` }),
    );

    aurora.registerAgent(
      { id: "planner", model: "deterministic/planner", instructions: "Plan the work." },
      new DeterministicLLM("deterministic/planner"),
    );
    aurora.registerAgent(
      { id: "writer", model: "deterministic/writer", instructions: "Write the report." },
      new DeterministicLLM("deterministic/writer"),
    );

    const graph = new GraphBuilder()
      .addTask({
        id: "plan",
        name: "plan the work",
        agent: "planner",
        input: { prompt: "call: lookup with: { \"key\": \"staging\" }" },
      })
      .addTask({
        id: "write",
        name: "write the report",
        agent: "writer",
        input: { prompt: "summarize the plan" },
      })
      .addDependency("plan", "write")
      .build();

    // Capture every event on the bus, as an SSE gateway would.
    const observed: Array<SchedulerEvent | AgentEvent> = [];
    const unsubscribe = aurora.bus.subscribe("*", (event) => observed.push(event));

    const summary = await aurora.runAndCollect(graph);

    // Tool-call loop: the planner's prompt triggers the `lookup` tool.
    expect(observed.some((e) => e.type === "agent.tool.start" && e.name === "lookup")).toBe(true);
    expect(observed.some((e) => e.type === "agent.tool.result" && e.name === "lookup")).toBe(true);
    expect(observed.some((e) => e.type === "agent.finished")).toBe(true);

    // DAG wiring: plan must finish before write starts.
    const planDone = observed.findIndex((e) => e.type === "task.succeeded" && e.taskId === "plan");
    const writeStarted = observed.findIndex((e) => e.type === "task.started" && e.taskId === "write");
    expect(planDone).toBeGreaterThanOrEqual(0);
    expect(writeStarted).toBeGreaterThan(planDone);

    expect(summary.status).toBe("succeeded");
    expect(summary.results).toHaveLength(2);
    const write = summary.results.find((r) => r.id === "write");
    expect(String(write!.output)).toContain("deterministic/writer");

    unsubscribe();
    await aurora.shutdown();
  });

  it("marks a run failed and skips dependents when an agent has no LLM backend", async () => {
    const aurora = Aurora.create({ tracing: { enabled: false } });
    aurora.agent({ id: "ghost", model: "none", instructions: "hi" }); // never bound to an LLM

    const graph = new GraphBuilder()
      .addTask({ id: "a", name: "a", agent: "ghost" })
      .addTask({ id: "b", name: "b", agent: "ghost" })
      .addDependency("a", "b")
      .build();

    const events = await collect(aurora.run(graph));
    const finished = events.find((e) => e.type === "run.finished");
    expect(finished!.status).toBe("failed");
    const results = new Map(finished!.results.map((r) => [r.id, r.status]));
    expect(results.get("a")).toBe("failed");
    expect(results.get("b")).toBe("skipped");
    await aurora.shutdown();
  });

  it("streams bus events through observe() as an async generator", async () => {
    const aurora = Aurora.create({ tracing: { enabled: false } });
    aurora.registerAgent(
      { id: "worker", model: "deterministic/worker", instructions: "do the thing" },
      new DeterministicLLM("deterministic/worker"),
    );
    const graph = new GraphBuilder()
      .addTask({ id: "w", name: "w", agent: "worker", input: { prompt: "go" } })
      .build();

    const stream = aurora.bus.observe("task.started", "run.finished");
    const collecting = collect(stream);
    await aurora.runAndCollect(graph);
    await aurora.bus.close();

    const events = await collecting;
    expect(events.some((e) => e.type === "task.started" && e.taskId === "w")).toBe(true);
    expect(events.some((e) => e.type === "run.finished")).toBe(true);
    await aurora.shutdown();
  });
});
