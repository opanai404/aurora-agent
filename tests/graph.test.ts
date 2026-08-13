// ─────────────────────────────────────────────────────────────
// AURORA · graph builder and validation tests
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import { describe, expect, it } from "vitest";
import { GraphBuilder } from "../src/graph/graph.js";
import { CycleDetectedError, DuplicateNodeError, MissingDependencyError } from "../src/errors.js";

describe("GraphBuilder", () => {
  it("builds a valid DAG with a deterministic topological order", () => {
    const graph = new GraphBuilder()
      .addTask({ id: "a", name: "fetch" })
      .addTask({ id: "b", name: "parse" })
      .addTask({ id: "c", name: "summarize" })
      .addDependency("a", "b")
      .addDependency("a", "c")
      .addDependency("b", "c")
      .build();

    expect(graph.taskCount).toBe(3);
    expect(graph.topologicalOrder()).toEqual(["a", "b", "c"]);
    expect(graph.roots()).toEqual(["a"]);
    expect(graph.leaves()).toEqual(["c"]);
    expect(graph.dependenciesOf("c")).toEqual(["a", "b"]);
    expect(graph.dependentsOf("a")).toEqual(["b", "c"]);
  });

  it("rejects duplicate task ids", () => {
    const builder = new GraphBuilder().addTask({ id: "a", name: "A" });
    expect(() => builder.addTask({ id: "a", name: "A2" })).toThrow(DuplicateNodeError);
  });

  it("rejects edges that reference unknown nodes", () => {
    const builder = new GraphBuilder().addTask({ id: "a", name: "A" });
    expect(() => builder.addDependency("a", "ghost")).toThrow(MissingDependencyError);
    expect(() => builder.addDependency("ghost", "a")).toThrow(MissingDependencyError);
  });

  it("rejects cyclic graphs and names the cycle", () => {
    const builder = new GraphBuilder()
      .addTask({ id: "a", name: "A" })
      .addTask({ id: "b", name: "B" })
      .addDependency("a", "b")
      .addDependency("b", "a");
    expect(() => builder.build()).toThrow(CycleDetectedError);
    expect(() => builder.build()).toThrow(/cycle/i);
  });

  it("detects longer cycles, not just back edges", () => {
    const builder = new GraphBuilder()
      .addTask({ id: "a", name: "A" })
      .addTask({ id: "b", name: "B" })
      .addTask({ id: "c", name: "C" })
      .addTask({ id: "d", name: "D" })
      .addDependency("a", "b")
      .addDependency("b", "c")
      .addDependency("c", "d")
      .addDependency("d", "b");
    expect(() => builder.build()).toThrow(CycleDetectedError);
  });

  it("deduplicates repeated edges", () => {
    const builder = new GraphBuilder()
      .addTask({ id: "a", name: "A" })
      .addTask({ id: "b", name: "B" })
      .addDependency("a", "b")
      .addDependency("a", "b");
    const graph = builder.build();
    expect(graph.edges).toHaveLength(1);
    expect(graph.dependenciesOf("b")).toEqual(["a"]);
  });

  it("is deterministic across builds of the same spec", () => {
    const spec = () =>
      new GraphBuilder()
        .addTask({ id: "x", name: "X" })
        .addTask({ id: "y", name: "Y" })
        .addTask({ id: "z", name: "Z" })
        .addDependency("x", "y")
        .addDependency("x", "z")
        .addDependency("y", "z")
        .build();
    expect(spec().topologicalOrder()).toEqual(spec().topologicalOrder());
  });

  it("computes transitive ancestry", () => {
    const graph = new GraphBuilder()
      .addTask({ id: "a", name: "A" })
      .addTask({ id: "b", name: "B" })
      .addTask({ id: "c", name: "C" })
      .addDependency("a", "b")
      .addDependency("b", "c")
      .build();
    expect(graph.isAncestor("a", "c")).toBe(true);
    expect(graph.isAncestor("c", "a")).toBe(false);
    expect(graph.isAncestor("a", "a")).toBe(false);
  });
});
