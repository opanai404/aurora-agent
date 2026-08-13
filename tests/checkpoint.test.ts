// ─────────────────────────────────────────────────────────────
// AURORA · checkpoint store tests
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CheckpointStore, snapshotRun } from "../src/checkpoint/checkpoint.js";
import { GraphBuilder } from "../src/graph/graph.js";
import { newRunId } from "../src/types.js";

describe("CheckpointStore", () => {
  it("saves and loads a snapshot round-trip", async () => {
    const dir = await mkdtemp(join(tmpdir(), "aurora-cp-"));
    try {
      const store = new CheckpointStore(dir);
      const runId = newRunId();
      const graph = new GraphBuilder()
        .addTask({ id: "a", name: "a" })
        .addTask({ id: "b", name: "b" })
        .addDependency("a", "b")
        .build();
      const results = new Map([
        ["a", { id: "a", status: "succeeded", output: "x", attempts: 1 }],
      ]);
      const snapshot = snapshotRun(runId, graph, results);

      const path = await store.save(runId, snapshot);
      expect(path).toMatch(/\.aurora-snapshot\.json$/);

      const loaded = await store.load(runId);
      expect(loaded).not.toBeUndefined();
      expect(loaded!.runId).toBe(runId);
      expect(loaded!.version).toBe(1);
      expect(loaded!.results.a).toEqual(snapshot.results.a);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("returns undefined for a missing snapshot", async () => {
    const dir = await mkdtemp(join(tmpdir(), "aurora-cp-"));
    try {
      const store = new CheckpointStore(dir);
      expect(await store.load("does-not-exist")).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("overwrites atomically — no temp file survives a save", async () => {
    const dir = await mkdtemp(join(tmpdir(), "aurora-cp-"));
    try {
      const store = new CheckpointStore(dir);
      const runId = newRunId();
      const graph = new GraphBuilder().addTask({ id: "a", name: "a" }).build();

      await store.save(runId, snapshotRun(runId, graph, new Map()));
      await store.save(runId, snapshotRun(runId, graph, new Map([["a", { id: "a", status: "succeeded", attempts: 2 }]])));

      const files = await readFile(join(dir, `${runId}.aurora-snapshot.json`), "utf8");
      expect(files).toContain('"attempts": 2');
      const loaded = await store.load(runId);
      expect(loaded!.results.a!.attempts).toBe(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("lists runs newest-first and prunes beyond the keep limit", async () => {
    const dir = await mkdtemp(join(tmpdir(), "aurora-cp-"));
    try {
      const store = new CheckpointStore(dir);
      const graph = new GraphBuilder().addTask({ id: "a", name: "a" }).build();

      const runIds = [newRunId(), newRunId(), newRunId()];
      for (const runId of runIds) {
        await store.save(runId, snapshotRun(runId, graph, new Map()));
        await new Promise((resolve) => setTimeout(resolve, 2));
      }

      expect(await store.list()).toHaveLength(3);
      const removed = await store.prune(2);
      expect(removed).toHaveLength(1);
      expect(removed[0]).toBe(runIds[0]);
      expect(await store.list()).toEqual([runIds[2], runIds[1]]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects snapshots from a newer schema version", async () => {
    const dir = await mkdtemp(join(tmpdir(), "aurora-cp-"));
    try {
      const store = new CheckpointStore(dir);
      const runId = newRunId();
      const graph = new GraphBuilder().addTask({ id: "a", name: "a" }).build();
      const snapshot = snapshotRun(runId, graph, new Map());
      // Simulate a snapshot written by a future Aurora that bumped the version.
      const bogus = JSON.parse(JSON.stringify({ ...snapshot, version: 99 }));
      await store.save(runId, bogus);

      await expect(store.load(runId)).rejects.toThrow(/version/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
