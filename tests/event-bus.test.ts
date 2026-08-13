// ─────────────────────────────────────────────────────────────
// AURORA · event bus tests
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import { describe, expect, it, vi } from "vitest";
import { EventBus } from "../src/events/bus.js";
import type { AuroraEvent } from "../src/types.js";
import { collect } from "../src/stream/stream.js";
import { sleep } from "./setup.js";

const started = (taskId: string): AuroraEvent => ({
  type: "task.started",
  runId: "r1",
  taskId,
  attempt: 1,
});

const finished = (runId = "r1"): AuroraEvent => ({
  type: "run.finished",
  runId,
  status: "succeeded",
  durationMs: 1,
  results: [],
});

describe("EventBus", () => {
  it("delivers published events to typed and wildcard listeners", () => {
    const bus = new EventBus<AuroraEvent>();
    const typed = vi.fn();
    const wildcard = vi.fn();
    bus.subscribe("task.started", typed);
    bus.subscribe("*", wildcard);

    bus.publish(started("a"));
    expect(typed).toHaveBeenCalledTimes(1);
    expect(wildcard).toHaveBeenCalledTimes(1);
  });

  it("unsubscribe stops delivery and is idempotent", () => {
    const bus = new EventBus<AuroraEvent>();
    const listener = vi.fn();
    const unsubscribe = bus.subscribe("*", listener);
    bus.publish(started("a"));
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    unsubscribe();
    bus.publish(started("b"));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(bus.listenerCount()).toBe(0);
  });

  it("supports async listeners and flush() waits for them", async () => {
    const bus = new EventBus<AuroraEvent>();
    const seen: string[] = [];
    bus.subscribe("task.started", async (event) => {
      await sleep(5);
      seen.push(event.taskId);
    });
    bus.publish(started("a"));
    bus.publish(started("b"));
    expect(seen).toEqual([]);
    await bus.flush();
    expect(seen.sort()).toEqual(["a", "b"]);
  });

  it("routes async listener rejections to onListenerError", async () => {
    const onError = vi.fn();
    const bus = new EventBus<AuroraEvent>({ onListenerError: onError });
    bus.subscribe("*", async () => {
      throw new Error("listener blew up");
    });
    bus.publish(started("a"));
    await bus.flush();
    expect(onError).toHaveBeenCalledOnce();
  });

  it("observe() streams events as a bounded async generator", async () => {
    const bus = new EventBus<AuroraEvent>();
    const observer = bus.observe();

    const first = observer.next();
    bus.publish(started("a"));
    expect((await first).value).toEqual(started("a"));

    const rest = collect(observer);
    bus.publish(started("b"));
    bus.publish(finished());
    bus.close();
    expect(await rest).toEqual([started("b"), finished()]);
  });

  it("observe() filters by type when given type names", async () => {
    const bus = new EventBus<AuroraEvent>();
    const stream = bus.observe("run.finished");
    const collector = collect(stream);

    bus.publish(started("a"));
    bus.publish(finished());
    bus.close();
    const events = await collector;
    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe("run.finished");
  });

  it("drops the oldest event when an observer buffer overflows", async () => {
    const onDropped = vi.fn();
    const bus = new EventBus<AuroraEvent>({ bufferSize: 4, onDropped });
    const observer = bus.observe();

    // Register the observer and drain exactly one event; the consumer is then
    // "busy" while the producer bursts, which is what overflows the buffer.
    const firstPull = observer.next();
    bus.publish(started("t0")); // resolves the pending waiter directly
    for (let i = 1; i <= 10; i++) bus.publish(started(`t${i}`));
    await firstPull; // delivered t0 without buffering

    const remaining = collect(observer);
    bus.close();
    const events = await remaining;
    // The 10-event burst kept the newest 4: t7 … t10.
    expect(events.map((e) => e.taskId)).toEqual(["t7", "t8", "t9", "t10"]);
    expect(onDropped).toHaveBeenCalled(); // t1 … t6 evicted
  });

  it("observer streams end when the bus closes", async () => {
    const bus = new EventBus<AuroraEvent>();
    const stream = collect(bus.observe());
    bus.publish(started("a"));
    bus.close();
    const events = await stream;
    expect(events).toEqual([started("a")]);
    expect(bus.observerCount()).toBe(0);
  });
});
