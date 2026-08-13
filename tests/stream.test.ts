// ─────────────────────────────────────────────────────────────
// AURORA · stream helper tests
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import { describe, expect, it } from "vitest";
import { BoundedQueue, batch, collect, filter, map, merge, withBackpressure } from "../src/stream/stream.js";
import { AuroraError } from "../src/errors.js";

/** Helper to build an async iterable from an array. */
function from<T>(values: readonly T[]): AsyncIterable<T> {
  return (async function* () {
    for (const value of values) yield value;
  })();
}

describe("map / filter / collect", () => {
  it("maps and filters asynchronously", async () => {
    const doubled = map(from([1, 2, 3]), async (n) => n * 2);
    expect(await collect(doubled)).toEqual([2, 4, 6]);

    const evens = filter(from([1, 2, 3, 4]), (n) => n % 2 === 0);
    expect(await collect(evens)).toEqual([2, 4]);
  });

  it("passes the element index to transforms", async () => {
    const indexed = map(from(["a", "b"]), (value, index) => `${index}:${value}`);
    expect(await collect(indexed)).toEqual(["0:a", "1:b"]);
  });
});

describe("batch", () => {
  it("emits fixed-size batches and a trailing partial batch", async () => {
    expect(await collect(batch(from([1, 2, 3, 4, 5]), 2))).toEqual([[1, 2], [3, 4], [5]]);
  });

  it("does not lose elements when a timeout fires between batches", async () => {
    const batches = collect(batch(from([1, 2, 3, 4, 5, 6]), 4, { timeoutMs: 5 }));
    expect(await batches).toEqual([[1, 2, 3, 4], [5, 6]]);
  });

  it("rejects an invalid batch size", () => {
    expect(() => batch(from([]), 0)).toThrow(AuroraError);
  });
});

describe("BoundedQueue", () => {
  it("delivers FIFO and signals end on close", async () => {
    const queue = new BoundedQueue<number>(8);
    const results = collect(queue);
    queue.push(1);
    queue.push(2);
    queue.close();
    expect(await results).toEqual([1, 2]);
  });

  it("drops the oldest element on overflow and counts it", () => {
    const queue = new BoundedQueue<number>(2);
    queue.push(1);
    queue.push(2);
    queue.push(3);
    queue.push(4);
    expect(queue.size).toBe(2);
    expect(queue.dropped).toBe(2);
    const drained = collect(queue);
    queue.close();
    return drained.then((values) => expect(values).toEqual([3, 4]));
  });

  it("rejects a non-positive limit", () => {
    expect(() => new BoundedQueue<number>(0)).toThrow(AuroraError);
  });
});

describe("merge", () => {
  it("interleaves sources preserving arrival order", async () => {
    const events = collect(
      merge(
        from(["a1", "a2", "a3"]),
        from(["b1", "b2", "b3"]),
        from(["c1", "c2"]),
      ),
    );
    const all = await events;
    expect(all).toHaveLength(8);
    for (const prefix of ["a", "b", "c"]) {
      const letters = all.filter((value) => value.startsWith(prefix)).map((v) => v[1]);
      expect(letters).toEqual(["1", "2", "3"].slice(0, letters.length));
    }
  });

  it("propagates a source error", async () => {
    const failing = (async function* () {
      yield 1;
      throw new Error("source died");
    })();
    await expect(collect(merge(from([2]), failing))).rejects.toThrow(/source died/);
  });
});

describe("withBackpressure", () => {
  it("produces all values while bounding prefetch", async () => {
    let pulled = 0;
    let consumed = 0;
    let maxAhead = 0;
    const source = (async function* () {
      for (let i = 0; i < 100; i++) {
        pulled++;
        yield i;
      }
    })();

    const values: number[] = [];
    for await (const value of withBackpressure(source, { highWaterMark: 8 })) {
      values.push(value);
      consumed++;
      maxAhead = Math.max(maxAhead, pulled - consumed);
    }
    expect(values).toHaveLength(100);
    expect(maxAhead).toBeLessThanOrEqual(8); // producer never ran far ahead
    expect(pulled).toBe(100); // but nothing was lost
  });

  it("rejects a bad watermark", () => {
    expect(() => withBackpressure(from([1]), { highWaterMark: 0 })).toThrow(AuroraError);
  });
});
