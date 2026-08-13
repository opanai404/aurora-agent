// ─────────────────────────────────────────────────────────────
// AURORA · typed error hierarchy
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import type { NodeId } from "./types.js";

/**
 * Base class for every error raised by Aurora.
 *
 * The `retryable` flag is load-bearing: the scheduler only retries a failed
 * task when the raised error is retryable. Transient infrastructure failures
 * (timeouts, flaky MCP servers) set it to `true`; deterministic failures
 * (bad arguments, missing tools) leave it `false`.
 */
export class AuroraError extends Error {
  readonly retryable: boolean;

  constructor(message: string, options: { retryable?: boolean; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.retryable = options.retryable ?? false;
  }
}

/** Raised while a graph is being built or validated. */
export class GraphValidationError extends AuroraError {}

/** Raised when a graph contains a cycle (edges are `a → b → a`). */
export class CycleDetectedError extends GraphValidationError {
  constructor(readonly cycle: readonly NodeId[]) {
    super(`graph contains a dependency cycle: ${cycle.join(" → ")}`);
  }
}

/** Raised when a task id is added twice to the same graph. */
export class DuplicateNodeError extends GraphValidationError {
  constructor(readonly nodeId: string) {
    super(`task "${nodeId}" is already present in the graph`);
  }
}

/** Raised when an edge references a node that does not exist. */
export class MissingDependencyError extends GraphValidationError {
  constructor(readonly nodeId: string) {
    super(`edge references unknown node "${nodeId}"`);
  }
}

/** Raised for malformed MCP / JSON-RPC messages. */
export class ProtocolError extends AuroraError {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

/** Raised when a tool name is not registered on the current registry. */
export class ToolNotFoundError extends AuroraError {
  constructor(readonly toolName: string, readonly servers: readonly string[]) {
    super(
      `tool "${toolName}" is not registered (mounted servers: ${
        servers.length > 0 ? servers.join(", ") : "none"
      })`,
    );
  }
}

/** Raised when tool arguments fail input-schema validation. */
export class ToolArgumentError extends AuroraError {
  constructor(message: string) {
    super(message);
  }
}

/** Raised when a local tool name is registered twice. */
export class DuplicateToolError extends AuroraError {
  constructor(readonly toolName: string) {
    super(`tool "${toolName}" is already registered`);
  }
}

/** Raised when a server tool sync targets a server that was never mounted. */
export class ToolServerNotMountedError extends AuroraError {
  constructor(readonly serverName: string) {
    super(`MCP server "${serverName}" has not been mounted on the registry`);
  }
}

/** Raised when a task references an agent that does not exist. */
export class AgentNotFoundError extends AuroraError {
  constructor(readonly agentId: string) {
    super(`agent "${agentId}" is not registered on this runtime`);
  }
}

/** Raised when an agent misbehaves at runtime (missing backend, runaway loop). */
export class AgentExecutionError extends AuroraError {
  constructor(message: string) {
    super(message);
  }
}

/** Raised when a task exceeds its execution budget. Marked retryable. */
export class TimeoutError extends AuroraError {
  constructor(readonly timeoutMs: number) {
    super(`task timed out after ${timeoutMs}ms`, { retryable: true });
  }
}

/** Raised when the run is cancelled via an AbortSignal. */
export class SchedulerAbortedError extends AuroraError {
  constructor() {
    super("run aborted by signal");
  }
}

/** Raised when the scheduler makes no progress — a cycle slipped past validation. */
export class SchedulerStalledError extends AuroraError {
  constructor(readonly completed: number, readonly total: number) {
    super(`scheduler stalled with no runnable task (${completed}/${total} settled)`);
  }
}

export function isAuroraError(err: unknown): err is AuroraError {
  return err instanceof AuroraError;
}

/** Normalizes any thrown value to a single-line message. */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}
