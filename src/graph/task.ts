// ─────────────────────────────────────────────────────────────
// AURORA · graph node (Task)
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import type { NodeId, TaskResult, TaskSpec } from "../types.js";

/**
 * A graph node. `Task` is the mutable runtime view of an immutable
 * {@link TaskSpec}: it tracks in-edges (dependencies) and out-edges
 * (dependents) so the scheduler can resolve the DAG without re-deriving
 * adjacency on every tick.
 */
export class Task {
  readonly spec: TaskSpec;

  /** Ids of tasks that must finish before this one may start. */
  readonly dependencies = new Set<NodeId>();

  /** Ids of tasks that may only start once this one finishes. */
  readonly dependents = new Set<NodeId>();

  /** Settled scheduler result, if this task has been executed or skipped. */
  result?: TaskResult;

  constructor(spec: TaskSpec) {
    this.spec = spec;
  }

  get id(): NodeId {
    return this.spec.id;
  }

  get name(): string {
    return this.spec.name;
  }

  get dependencyCount(): number {
    return this.dependencies.size;
  }

  get dependentCount(): number {
    return this.dependents.size;
  }

  isLeaf(): boolean {
    return this.dependents.size === 0;
  }

  isRoot(): boolean {
    return this.dependencies.size === 0;
  }
}
