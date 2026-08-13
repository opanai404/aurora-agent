// ─────────────────────────────────────────────────────────────
// AURORA · checkpoint store (atomic run snapshots)
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Graph } from "../graph/graph.js";
import type { NodeId, RunId, TaskResult } from "../types.js";

const CHECKPOINT_VERSION = 1 as const;
const SUFFIX = ".aurora-snapshot.json";
const TMP_SUFFIX = ".tmp";

/** On-disk representation of a run's progress at one point in time. */
export interface CheckpointData {
  readonly version: typeof CHECKPOINT_VERSION;
  readonly runId: RunId;
  /** Serialized graph so a resumed run can detect topology drift. */
  readonly graph: {
    readonly nodes: readonly NodeId[];
    readonly edges: ReadonlyArray<readonly [from: NodeId, to: NodeId]>;
  };
  readonly results: Readonly<Record<NodeId, TaskResult>>;
  readonly updatedAt: number;
}

/** Codec bound to a schema version; future versions keep the same surface. */
interface Codec {
  encode(data: CheckpointData): string;
  decode(raw: string): CheckpointData;
}

/**
 * File-backed checkpoint store.
 *
 * Writes are atomic on POSIX: the snapshot is serialized to a temp file in the
 * same directory and `rename(2)`'d over the target, so a crash mid-write can
 * never corrupt the last good snapshot. Read it with {@link CheckpointStore.load}
 * and feed it back into a scheduler with the same `runId` to skip completed
 * work.
 *
 * Snapshot files are plain JSON under the caller's control — treat the
 * directory as trusted storage (see SECURITY.md).
 */
export class CheckpointStore {
  constructor(
    readonly dir: string,
    private readonly codec: Codec = jsonCodec,
  ) {}

  async save(runId: RunId, snapshot: CheckpointData): Promise<string> {
    await mkdir(this.dir, { recursive: true });
    const target = this.pathFor(runId);
    const tmp = `${target}${TMP_SUFFIX}`;
    await writeFile(tmp, this.codec.encode(snapshot), "utf8");
    await rename(tmp, target);
    return target;
  }

  async load(runId: RunId): Promise<CheckpointData | undefined> {
    let raw: string;
    try {
      raw = await readFile(this.pathFor(runId), "utf8");
    } catch (err) {
      if ((err as { code?: string }).code === "ENOENT") return undefined;
      throw err;
    }
    const snapshot = this.codec.decode(raw);
    if (snapshot.runId !== runId) {
      throw new Error(`checkpoint for "${snapshot.runId}" loaded under runId "${runId}"`);
    }
    return snapshot;
  }

  /** Every run id with a stored snapshot, newest first. */
  async list(): Promise<string[]> {
    const entries = await readdir(this.dir, { withFileTypes: true });
    const runs: Array<{ runId: string; updatedAt: number }> = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(SUFFIX)) continue;
      const runId = entry.name.slice(0, -SUFFIX.length);
      try {
        const raw = await readFile(this.pathFor(runId), "utf8");
        runs.push({ runId, updatedAt: this.codec.decode(raw).updatedAt });
      } catch {
        // Unreadable or corrupt snapshot — surface it as an entry with epoch 0
        // so it is a prune candidate rather than a silent tombstone.
        runs.push({ runId, updatedAt: 0 });
      }
    }
    runs.sort((a, b) => b.updatedAt - a.updatedAt);
    return runs.map((run) => run.runId);
  }

  /** Remove the oldest snapshots beyond `keep`, returning the deleted ids. */
  async prune(keep = 10): Promise<string[]> {
    const all = await this.list();
    const victims = all.slice(keep);
    await Promise.all(victims.map((runId) => rm(this.pathFor(runId), { force: true })));
    return victims;
  }

  async clear(): Promise<void> {
    for (const runId of await this.list()) {
      await rm(this.pathFor(runId), { force: true });
    }
  }

  private pathFor(runId: RunId): string {
    return join(this.dir, `${runId}${SUFFIX}`);
  }
}

/** Serialize a run's current state into a checkpoint payload. */
export function snapshotRun(runId: RunId, graph: Graph, results: ReadonlyMap<NodeId, TaskResult>): CheckpointData {
  const edges: Array<readonly [NodeId, NodeId]> = [];
  for (const id of graph.topologicalOrder()) {
    for (const dependent of graph.dependentsOf(id)) edges.push([id, dependent]);
  }
  return {
    version: CHECKPOINT_VERSION,
    runId,
    graph: {
      nodes: [...graph.topologicalOrder()],
      edges,
    },
    results: Object.fromEntries(results),
    updatedAt: Date.now(),
  };
}

const jsonCodec: Codec = {
  encode(data) {
    return `${JSON.stringify(data, null, 2)}\n`;
  },
  decode(raw) {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) {
      throw new Error("checkpoint is not a JSON object");
    }
    const data = parsed as Partial<CheckpointData>;
    if (data.version !== CHECKPOINT_VERSION) {
      throw new Error(
        `unsupported checkpoint version ${String(data.version)} (expected ${CHECKPOINT_VERSION})`,
      );
    }
    if (typeof data.runId !== "string" || !isResultsRecord(data.results)) {
      throw new Error("checkpoint payload is malformed");
    }
    return data as CheckpointData;
  },
};

function isResultsRecord(value: unknown): value is Record<NodeId, TaskResult> {
  if (typeof value !== "object" || value === null) return false;
  for (const [id, result] of Object.entries(value)) {
    if (typeof id !== "string") return false;
    const r = result as Partial<TaskResult>;
    if (typeof r.status !== "string" || typeof r.attempts !== "number") return false;
  }
  return true;
}
