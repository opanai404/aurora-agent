<!-- ────────────────────────────────────────────────────────────
  AURORA · design decisions
  SPDX-License-Identifier: MIT
  ──────────────────────────────────────────────────────────── -->

# Design Notes

This document records the decisions behind Aurora's shape. If a change
contradicts something here, the change should win only if the reasoning has
changed, and the doc should be updated in the same PR.

## 1. The graph is the API

Orchestration is expressed as a DAG of tasks, not as imperative glue. A graph
is immutable once built (`GraphBuilder` returns a frozen `Graph`), which makes
it trivially serializable — the checkpoint format is literally the graph plus
per-node results. Cycle detection runs at construction time, so the scheduler
can assume acyclicity and never has to re-derive it.

## 2. Events are a discriminated union, not callbacks

`SchedulerEvent | AgentEvent` is a closed set of tagged objects. This buys
three things:

- **Type safety.** Consumers match on `event.type` and get exact payload types.
- **Replayability.** Events are plain JSON; an SSE gateway (see
  `examples/sse-gateway.ts`) forwards them without adaptation.
- **Multicast for free.** The same object flows to the `run()` stream and to
  every bus observer, so `run()` consumers and side-channel subscribers cannot
  drift.

## 3. Bounded queues, drop-oldest, never block the scheduler

Slow consumers must not stall the orchestrator. Every observer stream is a
`BoundedQueue` with drop-oldest semantics: when a client cannot keep up, its
oldest buffered events are evicted (counted and reported via `onDropped`)
rather than unboundedly buffered or propagated as backpressure into the
scheduler. `withBackpressure` exists for the opposite case — a single producer
(LLM token stream) feeding a slow UI — where prefetch is bounded but *nothing
is dropped*.

The asymmetry is intentional: orchestrator liveness is worth more than an SSE
client's completeness. Consumers that need every event must drain faster than
the publisher produces, or attach a durable sink.

## 4. Checkpoints are per-run, overwrite-only, and atomic

A snapshot is a versioned JSON document written via temp-file-plus-rename, so a
crash mid-write can never corrupt the last good snapshot. Resume is
`runId`-scoped: load the latest snapshot, fold terminal results in, and execute
only what is unfinished. Stale `running`/`pending` entries from a crashed run
are discarded rather than guessed at.

Two consequences to keep in mind:

- Snapshots are **not** an audit log — each save replaces the previous one.
- Resuming trusts the snapshot's `output` values. Checkpoint directories are
  trusted storage (see `SECURITY.md`).

## 5. Retries are explicit and typed

Only errors marked `retryable` are retried. Timeouts and transient
infrastructure failures set the flag; argument errors and missing tools do not.
This keeps the retry policy from masking deterministic bugs. Backoff is
exponential (`base · 2^n`) and capped at 30s.

When a task exhausts its attempts, its transitive dependents are marked
`skipped` — the DAG fails loudly, not silently with fake "succeeded" leaves.

## 6. The scheduler is a producer/consumer pair

`Scheduler.run()` (the async generator) and `Scheduler.schedule()` (the
driver) communicate through a bounded queue. This exists because per-attempt
events — including `task.retrying` — are emitted from inside concurrent
promises, which a plain generator cannot do. The tradeoff is a tiny amount of
indirection; the payoff is that every attempt is observable.

Concurrency is incremental: tasks start the moment a slot is free, so a
long-running tail task does not delay unrelated branches.

## 7. MCP-native, not MCP-wrapped

Aurora does not bolt MCP onto an existing agent SDK. The tool boundary *is*
the MCP `Tool` type: local handlers register MCP-shaped schemas, server tools
arrive as-is, and `ToolRegistry.invoke` validates against the `inputSchema`
before dispatch. `registerZodTool` compiles a zod schema to `inputSchema` via
`z.toJSONSchema`, so zod and JSON-schema tools are indistinguishable on the
wire.

## 8. Tracing is optional and never semantic

Spans annotate execution; they never gate it. A disabled tracer is the
`@opentelemetry/api` no-op, so `startSpan`/`withSpan` are safe everywhere.
Custom attributes live under the `aurora.*` namespace so backends can index
them without colliding with the semantic-conventions contract.

## Non-goals for 0.1

- Distributed execution (multi-process workers) — see the roadmap.
- A durable event log / replay store.
- Persistent checkpoint backends beyond the local filesystem.
- An MCP server exposing Aurora itself (also on the roadmap).
