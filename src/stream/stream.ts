// ─────────────────────────────────────────────────────────────
// AURORA · async-stream helpers and bounded queue
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import { AuroraError } from "../errors.js";

/** A promise pair that can be resolved or rejected from outside. */
export interface Pending<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(err: unknown): void;
}

export function deferred<T>(): Pending<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * A single-consumer, bounded FIFO queue with async delivery.
 *
 * When the buffer is full, the oldest element is dropped (counted in
 * {@link BoundedQueue.dropped}) rather than blocking the producer — Aurora's
 * event streams favor liveness over completeness under overload, matching
 * the contract of the event bus observers.
 */
export class BoundedQueue<T> {
  private readonly buffer: T[] = [];
  private readonly waiters: Array<Pending<T | typeof CLOSED>> = [];
  private closed = false;
  private droppedCount = 0;

  constructor(
    readonly limit: number,
    private readonly onDrop?: (evicted: T) => void,
  ) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new AuroraError(`BoundedQueue limit must be a positive integer, got ${limit}`);
    }
  }

  /** Number of elements evicted because the buffer overflowed. */
  get dropped(): number {
    return this.droppedCount;
  }

  get size(): number {
    return this.buffer.length;
  }

  /**
   * Enqueue a value. A waiting consumer is woken directly; otherwise the value
   * is buffered, dropping the oldest element if the buffer is full.
   */
  push(value: T): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter !== undefined) {
      waiter.resolve(value);
      return;
    }
    if (this.buffer.length >= this.limit) {
      const evicted = this.buffer.shift()!;
      this.droppedCount++;
      this.onDrop?.(evicted);
    }
    this.buffer.push(value);
  }

  /** Await the next element, or `{ done: true }` once the queue is closed. */
  async next(): Promise<IteratorResult<T>> {
    const head = this.buffer.shift();
    if (head !== undefined) return { done: false, value: head };
    if (this.closed) return { done: true, value: undefined };
    const waiter = deferred<T | typeof CLOSED>();
    this.waiters.push(waiter);
    const value = await waiter.promise;
    if (value === CLOSED) return { done: true, value: undefined };
    return { done: false, value };
  }

  /** No more elements will be pushed; pending waiters are released. */
  close(): void {
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) waiter.resolve(CLOSED);
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T> {
    for (;;) {
      const next = await this.next();
      if (next.done) return;
      yield next.value;
    }
  }
}

/** Sentinel resolving a waiter when the queue closes without a value. */
const CLOSED = Symbol("BoundedQueue.closed");

/** Maps each element of an async iterable. */
export async function* map<T, U>(
  source: AsyncIterable<T>,
  transform: (value: T, index: number) => U | Promise<U>,
): AsyncGenerator<U> {
  let index = 0;
  for await (const value of source) {
    yield await transform(value, index++);
  }
}

/** Drops elements that fail a predicate. */
export async function* filter<T>(
  source: AsyncIterable<T>,
  predicate: (value: T, index: number) => boolean | Promise<boolean>,
): AsyncGenerator<T> {
  let index = 0;
  for await (const value of source) {
    if (await predicate(value, index++)) yield value;
  }
}

/**
 * Groups elements into fixed-size batches, emitting a partial batch after
 * `timeoutMs` of inactivity so the downstream stage is never starved on a
 * slow tail. Never drops values: an in-flight source pull is tracked and
 * resumed, so the timeout only delays — it cannot lose an element.
 */
export async function* batch<T>(
  source: AsyncIterable<T>,
  size: number,
  options: { timeoutMs?: number } = {},
): AsyncGenerator<T[]> {
  if (!Number.isInteger(size) || size < 1) {
    throw new AuroraError(`batch size must be a positive integer, got ${size}`);
  }
  const iterator = source[Symbol.asyncIterator]();
  const timeoutMs = options.timeoutMs;

  let current: T[] = [];
  let inflight: Promise<IteratorResult<T>> | undefined;
  const pull = (): Promise<IteratorResult<T>> => (inflight ??= iterator.next());

  for (;;) {
    const timeout: Promise<"timeout"> =
      timeoutMs === undefined
        ? new Promise(() => {
            /* no timeout configured — never settles */
          })
        : new Promise((resolve) => setTimeout(() => resolve("timeout"), timeoutMs));

    const winner = await Promise.race([
      pull().then((result) => ({ kind: "item" as const, result })),
      timeout.then(() => ({ kind: "timeout" as const })),
    ]);

    if (winner.kind === "timeout") {
      if (current.length > 0) {
        yield current;
        current = [];
      }
      continue;
    }

    inflight = undefined;
    if (winner.result.done) break;
    current.push(winner.result.value);
    if (current.length >= size) {
      yield current;
      current = [];
    }
  }

  if (current.length > 0) yield current;
}

/** Drains an async iterable into an array. */
export async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const value of source) out.push(value);
  return out;
}

/**
 * Pulls from `source` with bounded prefetch, re-pulling only when the consumer
 * has drained below half the watermark. This caps memory for producers that
 * emit faster than they are consumed (e.g. LLM token streams feeding a UI).
 */
export async function* withBackpressure<T>(
  source: AsyncIterable<T>,
  options: { highWaterMark?: number } = {},
): AsyncGenerator<T> {
  const highWaterMark = options.highWaterMark ?? 256;
  if (!Number.isInteger(highWaterMark) || highWaterMark < 1) {
    throw new AuroraError(`highWaterMark must be a positive integer, got ${highWaterMark}`);
  }
  const queue = new BoundedQueue<T>(highWaterMark);
  const iterator = source[Symbol.asyncIterator]();

  let eof = false;
  let producerError: unknown;
  let refilling = false;

  const refill = async (): Promise<void> => {
    if (refilling || eof) return;
    refilling = true;
    try {
      while (!eof && queue.size < highWaterMark) {
        const next = await iterator.next();
        if (next.done) {
          eof = true;
          queue.close();
          return;
        }
        queue.push(next.value);
      }
    } catch (err) {
      producerError = err;
      eof = true;
      queue.close();
    } finally {
      refilling = false;
    }
  };

  try {
    void refill();
    for (;;) {
      const next = await queue.next();
      if (next.done) {
        if (producerError !== undefined) throw producerError;
        return;
      }
      yield next.value;
      if (queue.size <= highWaterMark / 2 && !eof && producerError === undefined) {
        void refill();
      }
    }
  } finally {
    if (typeof iterator.return === "function") await iterator.return();
  }
}

/**
 * Interleaves several async iterables as elements arrive. Each source is
 * drained by its own task; results preserve arrival order, not source order.
 */
export async function* merge<T>(...sources: Array<AsyncIterable<T>>): AsyncGenerator<T> {
  if (sources.length === 0) return;
  const queue = new BoundedQueue<T>(Math.max(16, sources.length * 16));
  const errors = new Set<unknown>();
  let remaining = sources.length;

  for (const source of sources) {
    void (async () => {
      try {
        for await (const value of source) queue.push(value);
      } catch (err) {
        errors.add(err);
      } finally {
        remaining--;
        if (remaining === 0) queue.close();
      }
    })();
  }

  try {
    for await (const value of queue) yield value;
  } finally {
    queue.close();
    if (errors.size > 0) throw errors.values().next().value;
  }
}
