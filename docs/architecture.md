<!-- ────────────────────────────────────────────────────────────
  AURORA · architecture
  SPDX-License-Identifier: MIT
  ──────────────────────────────────────────────────────────── -->

# Aurora Architecture

Aurora is a graph-based orchestration runtime for fleets of MCP-capable LLM
agents. It is small by design: every subsystem maps to one directory under
`src/`, and the public surface is a single `Aurora` runtime plus a handful of
building blocks.

## Module map

| Directory | Responsibility | Key exports |
| --- | --- | --- |
| `src/graph/` | DAG construction, validation, and execution | `GraphBuilder`, `Graph`, `Scheduler` |
| `src/events/` | Typed multicast event bus | `EventBus` |
| `src/mcp/` | MCP protocol, clients, tool fleet | `MCPClient`, `ToolRegistry`, protocol helpers |
| `src/agents/` | Agent runtime and LLM abstraction | `Agent`, `LLMClient`, `DeterministicLLM` |
| `src/checkpoint/` | Atomic run snapshots | `CheckpointStore`, `snapshotRun` |
| `src/otel/` | OpenTelemetry tracing | `AuroraTracer`, `AuroraSemConv` |
| `src/stream/` | Async-stream helpers and bounded queue | `BoundedQueue`, `map`, `filter`, `batch`, `merge`, `withBackpressure` |

## Data flow

```
 host app ── TaskSpecs ──▶ GraphBuilder ──▶ Graph (validated DAG)
                                            │ topological order
                                            ▼
 scheduler ── concurrency · timeout · retry ──▶ task executor
     │                                          │
     │ SchedulerEvent                          ▼
     ▼                                        Agent tool-call loop
 event bus ── bounded observers ──▶ SSE / dashboards
     │
     └─▶ CheckpointStore ──▶ .aurora snapshots (resumable runs)
 every hop: AuroraTracer ──▶ OTel spans ──▶ OTLP / console
```

1. **Build.** `GraphBuilder` accumulates `TaskSpec`s and directed edges, then
   `build()` runs DFS cycle detection and a deterministic Kahn topological
   sort. A graph is immutable once built.
2. **Schedule.** `Scheduler.run(graph)` drives the DAG. A node becomes runnable
   when all of its predecessors settle; the scheduler launches runnable nodes
   up to `concurrency`, applies per-task timeouts, and retries retryable
   failures with exponential backoff. A permanently failed task transitively
   marks its dependents `skipped`.
3. **Execute.** Each task is handed to a `TaskExecutor`. The default runtime
   resolves the referenced `Agent` and streams its `AgentEvent`s; the agent's
   tool-call loop dispatches through the `ToolRegistry` into either local
   handlers or mounted MCP servers.
4. **Observe.** The scheduler and agents emit a discriminated union of events.
   `Aurora.run()` streams them directly and mirrors them onto the shared event
   bus, where SSE gateways and dashboards subscribe through per-consumer
   bounded queues.
5. **Persist.** After every settled task the scheduler writes a checkpoint
   snapshot. Re-running with the same `runId` hydrates from that snapshot and
   executes only the unfinished work.
6. **Trace.** Task execution and tool invocation run under
   `aurora.*`-namespaced spans exported over OTLP or to the console.

## Scheduler internals

The scheduler is a producer/consumer pair:

- `Scheduler.run()` is the async generator consumers see. It drains a bounded
  event queue.
- `Scheduler.schedule()` is the driver. It owns the dependency counters
  (`remaining`), the ready list, the active task map, retry/skip cascades, and
  checkpoint persistence, and it pushes events into the queue.

This split lets per-attempt events (including `task.retrying`) reach the
consumer even though attempts run inside concurrent promises. When the run
settles, `run()` closes the queue and yields a final `run.finished` carrying
the full result set.

Concurrency is incremental, not wave-based: `active.size` is capped at
`concurrency`, and each settled task immediately promotes newly-runnable
successors.

## Consistency model

- **Events are at-least-once per observer.** A slow observer that lets its
  bounded buffer overflow drops the oldest events and increments the dropped
  counter; it is never back-pressured into blocking the scheduler.
- **Checkpoints are per-run, overwrite-only.** A resume reads the latest
  snapshot for the `runId` and folds `succeeded`/`failed`/`skipped` results
  into the new run. Stale `running`/`pending` entries are discarded.
- **Spans are best-effort.** Tracing never changes execution semantics; a
  disabled tracer is a no-op.

See [design.md](design.md) for the reasoning behind these choices.
