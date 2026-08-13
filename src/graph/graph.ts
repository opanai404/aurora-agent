// ─────────────────────────────────────────────────────────────
// AURORA · DAG graph builder and validation
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import type { EdgeId, GraphEdge, NodeId, TaskSpec } from "../types.js";
import { CycleDetectedError, DuplicateNodeError, MissingDependencyError } from "../errors.js";
import { Task } from "./task.js";

const WHITE = 0; // unvisited
const GRAY = 1; // on the current DFS stack
const BLACK = 2; // fully explored

/**
 * Incrementally constructs a task graph. Edges are declared after the fact
 * with {@link GraphBuilder.addDependency}, so task specs stay free of
 * positional dependency arrays.
 */
export class GraphBuilder {
  private readonly tasks = new Map<NodeId, Task>();
  private readonly edges: GraphEdge[] = [];
  private readonly adjacency = new Map<NodeId, Set<NodeId>>();

  addTask(spec: TaskSpec): this {
    if (this.tasks.has(spec.id)) throw new DuplicateNodeError(spec.id);
    this.tasks.set(spec.id, new Task(spec));
    return this;
  }

  /** Declare `from` → `to`; repeats are idempotent. */
  addDependency(from: NodeId, to: NodeId, id?: EdgeId): this {
    const fromTask = this.tasks.get(from);
    const toTask = this.tasks.get(to);
    if (fromTask === undefined) throw new MissingDependencyError(from);
    if (toTask === undefined) throw new MissingDependencyError(to);

    let outs = this.adjacency.get(from);
    if (outs === undefined) {
      outs = new Set();
      this.adjacency.set(from, outs);
    }
    if (outs.has(to)) return this; // already declared

    outs.add(to);
    this.edges.push({ id: id ?? `${from}→${to}`, from, to });
    fromTask.dependents.add(to);
    toTask.dependencies.add(from);
    return this;
  }

  addEdges(pairs: ReadonlyArray<readonly [NodeId, NodeId]>): this {
    for (const [from, to] of pairs) this.addDependency(from, to);
    return this;
  }

  task(id: NodeId): Task | undefined {
    return this.tasks.get(id);
  }

  get size(): number {
    return this.tasks.size;
  }

  /** Validate the graph and freeze it into an immutable {@link Graph}. */
  build(): Graph {
    return new Graph(this.tasks, this.edges);
  }
}

/**
 * An immutable, validated DAG. Construction runs cycle detection and a stable
 * Kahn topological sort, so downstream consumers (the scheduler, checkpoint
 * serialization) can assume acyclic order.
 */
export class Graph {
  readonly nodes: ReadonlyMap<NodeId, Task>;
  readonly edges: readonly GraphEdge[];
  readonly indegree: ReadonlyMap<NodeId, number>;

  private readonly ordered: readonly NodeId[];

  constructor(tasks: ReadonlyMap<NodeId, Task>, edges: readonly GraphEdge[]) {
    this.nodes = new Map(tasks);
    this.edges = edges;

    const indegree = new Map<NodeId, number>();
    for (const id of this.nodes.keys()) indegree.set(id, 0);
    for (const edge of edges) indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
    this.indegree = indegree;

    const cycle = detectCycle(this.nodes);
    if (cycle !== undefined) throw new CycleDetectedError(cycle);

    this.ordered = kahnOrder(this.nodes, this.indegree);
  }

  get taskCount(): number {
    return this.nodes.size;
  }

  task(id: NodeId): Task | undefined {
    return this.nodes.get(id);
  }

  dependenciesOf(id: NodeId): readonly NodeId[] {
    return [...(this.nodes.get(id)?.dependencies ?? [])];
  }

  dependentsOf(id: NodeId): readonly NodeId[] {
    return [...(this.nodes.get(id)?.dependents ?? [])];
  }

  /** Nodes with no incoming edges, in declaration order. */
  roots(): readonly NodeId[] {
    return this.ordered.filter((id) => (this.indegree.get(id) ?? 0) === 0);
  }

  /** Nodes with no outgoing edges, in declaration order. */
  leaves(): readonly NodeId[] {
    return this.ordered.filter((id) => (this.nodes.get(id)?.dependentCount ?? 0) === 0);
  }

  /** Deterministic Kahn topological order — insertion order within a level. */
  topologicalOrder(): readonly NodeId[] {
    return this.ordered;
  }

  /** True when `from` transitively precedes `to`. */
  isAncestor(from: NodeId, to: NodeId): boolean {
    if (from === to) return false;
    const stack = [...this.dependentsOf(from)];
    const seen = new Set<NodeId>();
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (id === to) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...this.dependentsOf(id));
    }
    return false;
  }
}

/**
 * Iterative depth-first search with three-color marking. Returns the cycle
 * path (`[a, b, a]`) when a back edge lands on a GRAY node, else `undefined`.
 */
function detectCycle(tasks: ReadonlyMap<NodeId, Task>): NodeId[] | undefined {
  const color = new Map<NodeId, number>();
  for (const id of tasks.keys()) color.set(id, WHITE);

  const stack: NodeId[] = [];
  const visit = (id: NodeId): NodeId[] | undefined => {
    color.set(id, GRAY);
    stack.push(id);
    for (const next of tasks.get(id)!.dependents) {
      const nextColor = color.get(next)!;
      if (nextColor === GRAY) {
        const start = stack.indexOf(next);
        return [...stack.slice(start), next];
      }
      if (nextColor === WHITE) {
        const cycle = visit(next);
        if (cycle !== undefined) return cycle;
      }
    }
    color.set(id, BLACK);
    stack.pop();
    return undefined;
  };

  for (const id of tasks.keys()) {
    if (color.get(id) === WHITE) {
      const cycle = visit(id);
      if (cycle !== undefined) return cycle;
    }
  }
  return undefined;
}

/** Kahn's algorithm; the returned order is empty only for a cyclic graph. */
function kahnOrder(
  tasks: ReadonlyMap<NodeId, Task>,
  indegree: ReadonlyMap<NodeId, number>,
): NodeId[] {
  const remaining = new Map(indegree);
  const order: NodeId[] = [];
  const ready = [...tasks.keys()].filter((id) => (remaining.get(id) ?? 0) === 0);

  while (ready.length > 0) {
    const id = ready.shift()!;
    order.push(id);
    for (const next of tasks.get(id)!.dependents) {
      const left = remaining.get(next)! - 1;
      remaining.set(next, left);
      if (left === 0) ready.push(next);
    }
  }

  if (order.length !== tasks.size) {
    // Cycle detection ran first and already threw; this guards against
    // inconsistent input maps sneaking past the constructor.
    throw new CycleDetectedError(
      [...tasks.keys()].filter((id) => (remaining.get(id) ?? 0) > 0),
    );
  }
  return order;
}
