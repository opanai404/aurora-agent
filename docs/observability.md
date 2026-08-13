<!-- ────────────────────────────────────────────────────────────
  AURORA · observability
  SPDX-License-Identifier: MIT
  ──────────────────────────────────────────────────────────── -->

# Observability

Aurora instruments every hop of a run with OpenTelemetry traces. When tracing
is enabled (the default), task execution and tool invocation emit spans under
an `aurora.*` extension namespace, alongside the standard service resource.

## Span vocabulary

| Span name | Where | Attributes |
| --- | --- | --- |
| `aurora.task.execute` | One per task attempt | `aurora.run.id`, `aurora.task.id`, `aurora.task.name` |
| `aurora.tool.invoke` | One per local tool call | `aurora.tool.name` |
| `aurora.agent.tool` | Tool dispatch from the agent loop | `aurora.tool.name`, `aurora.agent.id` |

Attributes are deliberately flat strings so any trace backend can index them:

- `aurora.run.id` — the run the task belongs to; group by it to reconstruct a
  full pipeline.
- `aurora.task.id` / `aurora.task.name` — node identity in the graph.
- `aurora.agent.id` — which agent definition executed the work.
- `aurora.tool.name` — which tool was invoked.

`AuroraSemConv` in `src/otel/tracing.ts` is the single source of these names.

## Exporters

The tracer always attaches a `ConsoleSpanExporter` (for local debugging) and
adds an `OTLPTraceExporter` when `AURORA_OTEL_EXPORTER_ENDPOINT` is set:

```sh
AURORA_OTEL_EXPORTER_ENDPOINT=http://localhost:4318/v1/traces bun run examples/dag-pipeline.ts
```

Point it at any OTLP/HTTP collector — Jaeger, Tempo, Grafana, or a vendor
endpoint. Batch span processors handle batching and retry.

## Sampling

By default every span is recorded. For high-volume fleets, set
`AURORA_SAMPLE_RATIO` to a value in `[0, 1]`; a `TraceIdRatioBasedSampler` is
installed at the provider level, so a single trace is either fully sampled or
not.

## Correlating events and traces

The event bus and the trace exporter observe the same run but do not share an
id by default. To correlate an event with its trace, propagate the active
`traceId` into event metadata:

```ts
import { trace } from "@opentelemetry/api";

const span = trace.getActiveSpan();
const traceId = span?.spanContext().traceId;

// ... task metadata
const graph = new GraphBuilder()
  .addTask({ id: "a", name: "a", metadata: { traceId } })
  .build();
```

`task.metadata` is carried verbatim onto `aurora.task.*` spans, so the trace
id round-trips onto the child task span.

## Failure semantics

- Exceptions thrown by an executor or a tool handler are recorded on the span
  via `recordException` and the span status is set to `ERROR`.
- The scheduler does **not** fail the span of an aborted run; the
  `SchedulerAbortedError` propagates to the caller, who decides whether that
  is a failed trace or a cancelled one.

## Metrics

0.1 ships traces only. Task counters, queue depth, and backoff distributions
are a roadmap item (see the README roadmap); the span attributes above are
designed so a metrics pipeline can derive `tasks per run`, `task duration by
name`, and `tool error rate` from traces without schema changes.
