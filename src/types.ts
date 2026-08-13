// ─────────────────────────────────────────────────────────────
// AURORA · core domain types and event vocabulary
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import { randomBytes } from "node:crypto";

/** Stable identifier for a graph node (a schedulable task). */
export type NodeId = string;

/** Stable identifier for a directed edge between two tasks. */
export type EdgeId = string;

/** Identifier for a single scheduler run — or the continuation of one. */
export type RunId = string;

export type TaskStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "skipped"
  | "cancelled";

/** Immutable description of a single schedulable unit of work. */
export interface TaskSpec {
  /** Unique node id within the graph. */
  readonly id: NodeId;
  /** Human-readable label; surfaces in events, spans, and checkpoints. */
  readonly name: string;
  /** Id of the agent this task is executed by (resolved by the host runtime). */
  readonly agent?: string;
  /** Static payload passed to the agent. */
  readonly input?: Record<string, unknown>;
  /** Per-task execution budget; overrides the scheduler default. */
  readonly timeoutMs?: number;
  /** Extra attempts beyond the first. */
  readonly retries?: number;
  /** Base exponential backoff between attempts. */
  readonly retryBackoffMs?: number;
  /** Arbitrary key/value metadata attached to spans and snapshots. */
  readonly metadata?: Record<string, string>;
}

/** Terminal state of a single task after scheduling. */
export interface TaskResult {
  readonly id: NodeId;
  readonly status: TaskStatus;
  readonly output?: unknown;
  readonly error?: string;
  readonly attempts: number;
  readonly startedAt?: number;
  readonly finishedAt?: number;
}

export interface GraphEdge {
  readonly id: EdgeId;
  readonly from: NodeId;
  readonly to: NodeId;
}

// ── event vocabulary ─────────────────────────────────────────

export type SchedulerEvent =
  | { readonly type: "run.started"; runId: RunId; taskCount: number }
  | { readonly type: "task.started"; runId: RunId; taskId: NodeId; attempt: number }
  | {
      readonly type: "task.retrying";
      runId: RunId;
      taskId: NodeId;
      attempt: number;
      error: string;
      backoffMs: number;
    }
  | {
      readonly type: "task.succeeded";
      runId: RunId;
      taskId: NodeId;
      attempts: number;
      durationMs: number;
      output?: unknown;
    }
  | {
      readonly type: "task.failed";
      runId: RunId;
      taskId: NodeId;
      attempts: number;
      error: string;
    }
  | { readonly type: "task.skipped"; runId: RunId; taskId: NodeId; reason: string }
  | {
      readonly type: "run.finished";
      runId: RunId;
      status: "succeeded" | "failed";
      durationMs: number;
      results: readonly TaskResult[];
    };

export type AgentEvent =
  | { readonly type: "agent.delta"; agentId: string; content: string }
  | {
      readonly type: "agent.tool.start";
      agentId: string;
      name: string;
      arguments: Record<string, unknown>;
    }
  | {
      readonly type: "agent.tool.result";
      agentId: string;
      name: string;
      output?: unknown;
      error?: string;
    }
  | { readonly type: "agent.finished"; agentId: string; output: string };

/** Union accepted by the top-level event bus. */
export type AuroraEvent = SchedulerEvent | AgentEvent;

/** Generates a collision-resistant run id, e.g. `kr7z1q-9d3f21ac`. */
export function newRunId(): RunId {
  return `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
}
