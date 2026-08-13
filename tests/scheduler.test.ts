// ─────────────────────────────────────────────────────────────
// AURORA · scheduler tests
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GraphBuilder, type Graph } from "../src/graph/graph.js";
import { Scheduler } from "../src/graph/scheduler.js";
import { AuroraError, CycleDetectedError } from "../src/errors.js";
import { newRunId } from "../src/types.js";
import { CheckpointStore } from "../src/checkpoint/checkpoint.js";
import { collect } from "../src/stream/stream.js";
import { sleep } from "./setup.js";

/** Builds a chain a→b→…→z from a list of node names. */
function chain(...nodes: string[]): Graph {
  const builder = new GraphBuilder();
  for (const id of nodes) builder.addTask({ id, name: id });
  for (let i = 0; i < nodes.length - 1; i++) builder.addDependency(nodes[i]!, nodes[i + 1]!);
  return builder.build();
}

/** Builds a diamond where `head` fans out to `width` mids and joins at `tail`. */
function diamond(width: number): Graph {
  const builder = new GraphBuilder()
    .addTask({ id: "head", name: "head" })
    .addTask({ id: "tail", name: "tail" });
  for (let i = 0; i < width; i++) {
    builder
      .addTask({ id: `mid-${i}`, name: `mid-${i}` })
      .addDependency("head", `mid-${i}`)
      .addDependency(`mid-${i}`, "tail");
  }
  return builder.build();
}

describe("Scheduler", () => {
  it("executes tasks in dependency order", async () => {
    const order: string[] = [];
    const scheduler = new Scheduler({
      concurrency: 2,
      executor: async (task) => {
        order.push(task.id);
        return task.id;
      },
    });

    const events = await collect(scheduler.run(chain("a", "b", "c", "d")));
    expect(order[0]).toBe("a");
    expect(order.indexOf("b")).toBeLessThan(order.indexOf("d"));
    expect(order).toEqual(["a", "b", "c", "d"]);
    expect(events[0]!.type).toBe("run.started");
    expect(events.at(-1)!.type).toBe("run.finished");
  });

  it("respects the concurrency limit", async () => {
    let active = 0;
    let peak = 0;
    const scheduler = new Scheduler({
      concurrency: 2,
      executor: async () => {
        active++;
        peak = Math.max(peak, active);
        await sleep(10);
        active--;
        return null;
      },
    });
    await collect(scheduler.run(diamond(8)));
    expect(peak).toBeLessThanOrEqual(2);
    expect(peak).toBe(2); // the limit is actually reached
  });

  it("retries a flaky task until it succeeds", async () => {
    let calls = 0;
    const scheduler = new Scheduler({
      concurrency: 1,
      defaultRetries: 3,
      retryBackoffMs: 1,
      executor: async () => {
        calls++;
        if (calls < 3) throw new AuroraError("flaky", { retryable: true });
        return "ok";
      },
    });

    const events = await collect(scheduler.run(chain("a")));
    expect(calls).toBe(3);
    const started = events.filter((e) => e.type === "task.started");
    expect(started).toHaveLength(3);
    const finished = events.find((e) => e.type === "run.finished");
    expect(finished!.status).toBe("succeeded");
  });

  it("skips transitive dependents when an upstream task fails permanently", async () => {
    const scheduler = new Scheduler({
      concurrency: 2,
      defaultRetries: 0,
      executor: async (task) => {
        if (task.id === "a") throw new AuroraError("boom", { retryable: false });
        return task.id;
      },
    });

    const graph = new GraphBuilder()
      .addTask({ id: "a", name: "a" })
      .addTask({ id: "b", name: "b" })
      .addTask({ id: "c", name: "c" })
      .addTask({ id: "d", name: "d" })
      .addDependency("a", "b")
      .addDependency("a", "c")
      .addDependency("b", "d")
      .addDependency("c", "d")
      .build();

    const events = await collect(scheduler.run(graph));
    const skipped = events.filter((e) => e.type === "task.skipped").map((e) => e.taskId);
    expect(skipped.sort()).toEqual(["b", "c", "d"]);

    const finished = events.find((e) => e.type === "run.finished");
    expect(finished!.status).toBe("failed");
    const results = new Map(finished!.results.map((r) => [r.id, r.status]));
    expect(results.get("a")).toBe("failed");
    expect(results.get("d")).toBe("skipped");
  });

  it("honors the per-task timeout", async () => {
    const scheduler = new Scheduler({
      concurrency: 1,
      defaultRetries: 0,
      defaultTimeoutMs: 5,
      executor: async () => {
        await sleep(50);
        return "late";
      },
    });

    const events = await collect(scheduler.run(chain("a")));
    const failed = events.find((e) => e.type === "task.failed");
    expect(failed).toBeDefined();
    expect(failed!.error).toMatch(/timed out/i);
  });

  it("aborts a run via AbortSignal", async () => {
    const controller = new AbortController();
    const scheduler = new Scheduler({
      concurrency: 1,
      defaultRetries: 0,
      executor: async () => {
        controller.abort();
        await sleep(10);
        return "late";
      },
    });
    await expect(collect(scheduler.run(chain("a", "b"), { signal: controller.signal }))).rejects.toThrow(
      /aborted/i,
    );
  });

  it("resumes from a checkpoint without re-executing completed tasks", async () => {
    const dir = await mkdtemp(join(tmpdir(), "aurora-cp-"));
    const checkpoint = new CheckpointStore(dir);
    const runId = newRunId();
    let calls = 0;
    const scheduler = new Scheduler({
      concurrency: 1,
      checkpoint,
      executor: async (task) => {
        calls++;
        return task.id;
      },
    });

    await collect(scheduler.run(chain("a", "b", "c"), { runId }));
    expect(calls).toBe(3);

    calls = 0;
    const events = await collect(scheduler.run(chain("a", "b", "c"), { runId }));
    expect(calls).toBe(0); // nothing re-executed
    const finished = events.find((e) => e.type === "run.finished");
    expect(finished!.results).toHaveLength(3);

    await rm(dir, { recursive: true, force: true });
  });

  it("rejects a cyclic graph at build time", () => {
    const builder = new GraphBuilder()
      .addTask({ id: "a", name: "A" })
      .addTask({ id: "b", name: "B" })
      .addDependency("a", "b")
      .addDependency("b", "a");
    expect(() => builder.build()).toThrow(CycleDetectedError);
  });
});
