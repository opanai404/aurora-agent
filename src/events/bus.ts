// ─────────────────────────────────────────────────────────────
// AURORA · typed, bounded event bus
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import type { AuroraEvent } from "../types.js";
import { BoundedQueue } from "../stream/stream.js";

export type Listener<T> = (event: T) => void | Promise<void>;

export interface EventBusOptions<T> {
  /** Per-observer bounded queue size (the observe() streams). */
  bufferSize?: number;
  /** Called when an event is evicted from an observer's full buffer. */
  onDropped?: (event: T) => void;
  /** Called when an async listener rejects; defaults to console.error. */
  onListenerError?: (err: unknown) => void;
}

/**
 * A multicast event bus for the Aurora event vocabulary.
 *
 * - Synchronous listeners are invoked inline on `publish`.
 * - Async listeners are tracked and awaited by {@link EventBus.flush}.
 * - `observe(...types)` returns a per-consumer bounded stream, so slow SSE
 *   clients drop events instead of blocking the scheduler.
 */
export class EventBus<T extends { readonly type: string } = AuroraEvent> {
  private readonly listeners = new Map<string, Set<Listener<T>>>();
  private readonly observers = new Set<BoundedQueue<T>>();
  private readonly pending = new Set<Promise<void>>();
  private readonly options: Required<Pick<EventBusOptions<T>, "bufferSize">> & EventBusOptions<T>;

  constructor(options: EventBusOptions<T> = {}) {
    this.options = { bufferSize: options.bufferSize ?? 1024, ...options };
  }

  /**
   * Subscribe to one event type, or `"*"` for everything.
   * Returns an unsubscribe function; re-subscribing is idempotent.
   */
  subscribe(type: string | "*", listener: Listener<T>): () => void {
    let set = this.listeners.get(type);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
    return () => {
      set!.delete(listener);
      if (set!.size === 0) this.listeners.delete(type);
    };
  }

  /** Publish an event to all matching listeners and observers. */
  publish(event: T): void {
    const wildcard = this.listeners.get("*");
    if (wildcard !== undefined) {
      for (const listener of wildcard) this.invoke(listener, event);
    }
    const typed = this.listeners.get(event.type);
    if (typed !== undefined) {
      for (const listener of typed) this.invoke(listener, event);
    }
    for (const queue of this.observers) queue.push(event);
  }

  private invoke(listener: Listener<T>, event: T): void {
    try {
      const result = listener(event);
      if (result instanceof Promise) {
        const tracked = result.catch((err: unknown) => {
          (this.options.onListenerError ?? console.error)(err);
        });
        this.pending.add(tracked);
        void tracked.finally(() => this.pending.delete(tracked));
      }
    } catch (err) {
      (this.options.onListenerError ?? console.error)(err);
    }
  }

  /** Resolve once all async listeners have settled. */
  async flush(): Promise<void> {
    await Promise.allSettled([...this.pending]);
  }

  /**
   * Return a bounded async stream of events. Filter by type via the variadic
   * arguments; no arguments yields every event. When a slow consumer lets its
   * buffer overflow, the oldest events are dropped and reported through the
   * bus's `onDropped` hook.
   */
  async *observe(...types: string[]): AsyncGenerator<T> {
    const queue = new BoundedQueue<T>(this.options.bufferSize, this.options.onDropped);
    this.observers.add(queue);
    try {
      for await (const event of queue) {
        if (types.length === 0 || types.includes(event.type)) yield event;
      }
    } finally {
      this.observers.delete(queue);
    }
  }

  /** Number of subscribed listeners for a type, or all types. */
  listenerCount(type?: string): number {
    if (type !== undefined) return this.listeners.get(type)?.size ?? 0;
    let total = 0;
    for (const set of this.listeners.values()) total += set.size;
    return total;
  }

  observerCount(): number {
    return this.observers.size;
  }

  /** Release every observer stream. Future publishes are no-ops for them. */
  close(): void {
    for (const queue of this.observers) queue.close();
    this.observers.clear();
    this.listeners.clear();
  }
}
