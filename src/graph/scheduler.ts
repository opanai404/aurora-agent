// ─────────────────────────────────────────────────────────────
// AURORA · DAG task scheduler
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import type { AuroraEvent, NodeId, RunId, SchedulerEvent, TaskResult } from "../types.js";
import { newRunId } from "../types.js";
import {
  AuroraError,
  errorMessage,
  isAuroraError,
  SchedulerAbortedError,
  SchedulerStalledError,
  TimeoutError,
} from "../errors.js";
import { Graph } from "./graph.js";
import { Task } from "./task.js";
import { BoundedQueue } from "../stream/stream.js";
import type { EventBus } from "../events/bus.js";
import type { CheckpointStore } from "../checkpoint/checkpoint.js";
import { snapshotRun } from "../checkpoint/checkpoint.js";
import { AuroraSemConv, type AuroraTracer } from "../otel/tracing.js";

/** Payload handed to a task executor; carries run-scoped affordances. */
export interface ExecutionContext {
  readonly runId: RunId;
  /** 1-based attempt counter (1 for the first execution). */
  readonly attempt: number;
  readonly signal?: AbortSignal;
  /** Convenience bus for streaming intermediate events to consumers. */
  readonly bus?: EventBus<AuroraEvent>;
  readonly metadata?: ReadonlyMap<string, string>;
}

export type TaskExecutor = (task: Task, context: ExecutionContext) => Promise<unknown>;

export interface SchedulerOptions {
  /** Executes a single task and returns its output value. */
  executor: TaskExecutor;
  /** Max tasks running at once. */
  concurrency?: number;
  /** Default per-task timeout. */
  defaultTimeoutMs?: number;
  /** Default extra attempts beyond the first. */
  defaultRetries?: number;
  /** Base exponential backoff. */
  retryBackoffMs?: number;
  /** Persists progress; a resumed run skips already-succeeded tasks. */
  checkpoint?: CheckpointStore;
  /** Instrument task execution with OpenTelemetry spans. */
  tracer?: AuroraTracer;
}

export interface RunOptions {
  /** Reuse a run id to resume from an existing checkpoint. */
  runId?: RunId;
  /** Cancels the run; in-flight tasks are aborted at the next await. */
  signal?: AbortSignal;
}

export interface RunSummary {
  readonly runId: RunId;
  readonly status: "succeeded" | "failed";
  readonly durationMs: number;
  readonly results: readonly TaskResult[];
}

const MAX_BACKOFF_MS = 30_000;

/**
 * Executes a validated DAG with bounded concurrency.
 *
 * Scheduling is incremental, not wave-based: tasks are launched as soon as
 * their dependencies settle and a concurrency slot is free, and the run
 * completes the moment the last task settles. Each task gets per-attempt
 * events on the returned stream, exponential-backoff retries for retryable
 * failures, and a hard timeout. When a task fails permanently, its transitive
 * dependents are marked `skipped` rather than executed.
 *
 * The scheduler is a producer/consumer pair: `schedule()` drives the graph and
 * pushes events into a bounded queue; `run()` drains that queue as an async
 * generator. This keeps per-attempt events (including retries) observable
 * without abandoning generator-based control flow.
 */
export class Scheduler {
  private readonly options: Required<
    Pick<
      SchedulerOptions,
      "executor" | "concurrency" | "defaultTimeoutMs" | "defaultRetries" | "retryBackoffMs"
    >
  > &
    SchedulerOptions;

  constructor(options: SchedulerOptions) {
    const concurrency = options.concurrency ?? 8;
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new AuroraError(`concurrency must be a positive integer, got ${concurrency}`);
    }
    this.options = {
      executor: options.executor,
      concurrency,
      defaultTimeoutMs: options.defaultTimeoutMs ?? 60_000,
      defaultRetries: options.defaultRetries ?? 2,
      retryBackoffMs: options.retryBackoffMs ?? 250,
      checkpoint: options.checkpoint,
      tracer: options.tracer,
    };
  }

  async *run(graph: Graph, options: RunOptions = {}): AsyncGenerator<SchedulerEvent> {
    const runId = options.runId ?? newRunId();
    const events = new BoundedQueue<SchedulerEvent>(4096);

    yield { type: "run.started", runId, taskCount: graph.taskCount };

    const runPromise = this.schedule(graph, runId, options, events).then(
      (summary) => {
        events.close();
        return summary;
      },
      (err: unknown) => {
        events.close();
        throw err;
      },
    );

    try {
      for await (const event of events) yield event;
    } finally {
      const summary = await runPromise;
      yield {
        type: "run.finished",
        runId,
        status: summary.status,
        durationMs: summary.durationMs,
        results: summary.results,
      };
    }
  }

  /** Drives the DAG to completion, publishing events into `events`. */
  private async schedule(
    graph: Graph,
    runId: RunId,
    options: RunOptions,
    events: BoundedQueue<SchedulerEvent>,
  ): Promise<RunSummary> {
    const startedAt = performance.now();
    const total = graph.taskCount;
    const { signal } = options;

    const remaining = new Map<NodeId, number>(graph.indegree);
    const results = new Map<NodeId, TaskResult>();
    const ready: NodeId[] = [];
    const active = new Map<NodeId, Promise<TaskResult>>();
    let completed = 0;
    let anyFailed = false;

    const push = (event: SchedulerEvent): void => events.push(event);

    /** Record a settled task, decrement its dependents, and promote ready ones. */
    const settle = (id: NodeId, result: TaskResult): void => {
      if (results.has(id)) return;
      results.set(id, result);
      completed++;
      anyFailed = anyFailed || result.status === "failed";
      for (const dependent of graph.dependentsOf(id)) {
        if (results.has(dependent)) continue;
        const left = remaining.get(dependent)! - 1;
        remaining.set(dependent, left);
        if (left === 0) ready.push(dependent);
      }
    };

    /** Mark a failed task's transitive dependents as skipped. */
    const markSkipped = (id: NodeId, reason: string): void => {
      for (const dependent of graph.dependentsOf(id)) {
        if (results.has(dependent)) continue;
        const skipped: TaskResult = {
          id: dependent,
          status: "skipped",
          error: reason,
          attempts: 0,
        };
        results.set(dependent, skipped);
        remaining.set(dependent, 0);
        completed++;
        push({ type: "task.skipped", runId, taskId: dependent, reason });
        markSkipped(dependent, reason);
      }
    };

    const assertAlive = (): void => {
      if (signal !== undefined && signal.aborted) throw new SchedulerAbortedError();
    };

    if (this.options.checkpoint !== undefined) {
      completed += await this.hydrate(graph, runId, remaining, results, markSkipped);
    }
    for (const id of graph.topologicalOrder()) {
      if (!results.has(id) && (remaining.get(id) ?? 0) === 0) ready.push(id);
    }

    while (completed < total) {
      assertAlive();
      while (ready.length > 0 && active.size < this.options.concurrency) {
        const id = ready.shift()!;
        assertAlive();
        active.set(id, this.executeTask(graph, id, runId, options, push));
      }
      if (active.size === 0) {
        throw new SchedulerStalledError(completed, total);
      }

      const settledId = await raceFirst(active);
      const result = await active.get(settledId)!;
      active.delete(settledId);

      if (result.status === "succeeded") {
        settle(settledId, result);
      } else {
        settle(settledId, result);
        markSkipped(settledId, `upstream task "${settledId}" failed`);
      }

      if (this.options.checkpoint !== undefined) {
        await this.options.checkpoint.save(runId, snapshotRun(runId, graph, results));
      }
    }

    return {
      runId,
      status: anyFailed ? "failed" : "succeeded",
      durationMs: Math.round(performance.now() - startedAt),
      results: [...results.values()],
    };
  }

  /**
   * Load a checkpoint for `runId` and fold it into the run state. Returns how
   * many tasks were settled directly from the snapshot:
   *
   * - `succeeded` → recorded; their dependents' counters drop.
   * - `failed` → recorded and treated as terminal; dependents are skipped.
   * - `skipped` → recorded as-is.
   * - `running`/`pending` → discarded; the crash that interrupted them
   *   invalidates any partial progress, so those tasks run from scratch.
   */
  private async hydrate(
    graph: Graph,
    runId: RunId,
    remaining: Map<NodeId, number>,
    results: Map<NodeId, TaskResult>,
    markSkipped: (id: NodeId, reason: string) => void,
  ): Promise<number> {
    const snapshot = await this.options.checkpoint!.load(runId);
    if (snapshot === undefined) return 0;

    let settled = 0;
    for (const id of graph.topologicalOrder()) {
      const result = snapshot.results[id];
      if (result === undefined || results.has(id)) continue;
      switch (result.status) {
        case "succeeded":
          results.set(id, result);
          settled++;
          for (const dependent of graph.dependentsOf(id)) {
            const left = remaining.get(dependent)! - 1;
            remaining.set(dependent, left);
          }
          break;
        case "failed":
          results.set(id, result);
          settled++;
          markSkipped(id, `upstream task "${id}" failed in a previous run`);
          break;
        case "skipped":
          results.set(id, result);
          settled++;
          break;
        default:
          // running / pending — re-execute from scratch
          break;
      }
    }
    return settled;
  }

  /** Execute one task with timeout, retries, and per-attempt events. */
  private async executeTask(
    graph: Graph,
    id: NodeId,
    runId: RunId,
    options: RunOptions,
    push: (event: SchedulerEvent) => void,
  ): Promise<TaskResult> {
    const task = graph.task(id)!;
    const timeoutMs = task.spec.timeoutMs ?? this.options.defaultTimeoutMs;
    const retries = task.spec.retries ?? this.options.defaultRetries;
    const baseBackoff = task.spec.retryBackoffMs ?? this.options.retryBackoffMs;
    const startedAt = performance.now();

    let attempts = 0;
    for (;;) {
      attempts++;
      push({ type: "task.started", runId, taskId: id, attempt: attempts });
      const attemptStart = performance.now();

      const context: ExecutionContext = {
        runId,
        attempt: attempts,
        signal: options.signal,
        metadata: task.spec.metadata,
      };

      try {
        const output = await this.withTimeout(timeoutMs, () =>
          this.withSpan(task, runId, () => this.options.executor(task, context)),
        );
        const finishedAt = performance.now();
        const result: TaskResult = {
          id,
          status: "succeeded",
          output,
          attempts,
          startedAt,
          finishedAt,
        };
        push({
          type: "task.succeeded",
          runId,
          taskId: id,
          attempts,
          durationMs: Math.round(finishedAt - attemptStart),
          output,
        });
        return result;
      } catch (err) {
        const message = errorMessage(err);
        const retryable =
          isRetryable(err) && attempts <= retries && !(options.signal?.aborted ?? false);

        if (retryable) {
          const backoffMs = Math.min(baseBackoff * 2 ** (attempts - 1), MAX_BACKOFF_MS);
          push({
            type: "task.retrying",
            runId,
            taskId: id,
            attempt: attempts,
            error: message,
            backoffMs,
          });
          await sleep(backoffMs);
          continue;
        }

        const result: TaskResult = {
          id,
          status: "failed",
          error: message,
          attempts,
          startedAt,
          finishedAt: performance.now(),
        };
        push({ type: "task.failed", runId, taskId: id, attempts, error: message });
        return result;
      }
    }
  }

  /** Race the executor against a hard deadline. */
  private async withTimeout<T>(timeoutMs: number, fn: () => Promise<T>): Promise<T> {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return fn();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new TimeoutError(timeoutMs)), timeoutMs);
    });
    try {
      return await Promise.race([fn(), deadline]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** Wrap the executor in an OpenTelemetry span when tracing is enabled. */
  private async withSpan(
    task: Task,
    runId: RunId,
    fn: () => Promise<unknown>,
  ): Promise<unknown> {
    const tracer = this.options.tracer;
    if (tracer === undefined) return fn();
    return tracer.withSpan(
      "aurora.task.execute",
      {
        // Task metadata rides verbatim onto the span (see docs/observability.md);
        // the reserved aurora.* keys below are declared last so they always win.
        ...(task.spec.metadata ?? {}),
        [AuroraSemConv.TASK_ID]: task.id,
        [AuroraSemConv.TASK_NAME]: task.spec.name,
        [AuroraSemConv.RUN_ID]: runId,
      },
      fn,
    );
  }
}

/** Returns the id of the first promise in `active` to settle. */
async function raceFirst(active: Map<NodeId, Promise<TaskResult>>): Promise<NodeId> {
  const entries = [...active.entries()];
  const winner = await Promise.race(
    entries.map(async ([id, promise]) => ({ id, value: await promise })),
  );
  return winner.id;
}

function isRetryable(err: unknown): boolean {
  return isAuroraError(err) ? err.retryable : false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
