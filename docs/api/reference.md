<!-- ────────────────────────────────────────────────────────────
  AURORA · public API reference
  SPDX-License-Identifier: MIT
  ──────────────────────────────────────────────────────────── -->

# API Reference

The entire public surface re-exports through the package root
(`import { ... } from "aurora-agent"`). This page is a condensed index; the
TSDoc on each symbol is the authoritative source.

## Aurora runtime

```ts
class Aurora {
  readonly config: AuroraConfig;
  readonly registry: ToolRegistry;
  readonly bus: EventBus<AuroraEvent>;
  readonly checkpoint?: CheckpointStore;
  readonly tracer: AuroraTracer;

  constructor(config?: AuroraInitOptions);
  static create(config?: AuroraInitOptions): Aurora;
  static fromEnv(env?: Record<string, string | undefined>): Aurora;

  agent(spec: AgentSpec): Agent;
  registerAgent(spec: AgentSpec, llm: LLMClient): Agent;

  run(graph: Graph, options?: RunOptions): AsyncGenerator<SchedulerEvent>;
  runAndCollect(graph: Graph, options?: RunOptions): Promise<RunSummary>;
  shutdown(): Promise<void>;
}
```

`run()` both yields events and mirrors them onto `bus`. Subscribe to the bus
for side-channel observation; iterate `run()` for flow control.

## Core types

- `TaskSpec` — `id`, `name`, `agent?`, `input?`, `timeoutMs?`, `retries?`,
  `retryBackoffMs?`, `metadata?`.
- `TaskResult` — `id`, `status`, `output?`, `error?`, `attempts`,
  `startedAt?`, `finishedAt?`.
- `SchedulerEvent` / `AgentEvent` — the closed event vocabulary; see
  `src/types.ts`.
- `newRunId(): RunId` — fresh, collision-resistant run id.

## graph

| Symbol | Notes |
| --- | --- |
| `GraphBuilder` | `addTask(spec)`, `addDependency(from, to, id?)`, `addEdges(pairs)`, `build()` |
| `Graph` | `task(id)`, `roots()`, `leaves()`, `topologicalOrder()`, `dependentsOf(id)`, `isAncestor(a, b)`, `taskCount` |
| `Scheduler` | `run(graph, { runId?, signal? })` streaming; options: `concurrency`, `defaultTimeoutMs`, `defaultRetries`, `retryBackoffMs`, `checkpoint?`, `tracer?` |
| `RunSummary` | `{ runId, status, durationMs, results }` |

Graph construction throws `CycleDetectedError`, `DuplicateNodeError`, and
`MissingDependencyError` — all `AuroraError` subclasses.

## events

```ts
class EventBus<T extends { type: string }> {
  subscribe(type: string | "*", listener: Listener<T>): () => void;
  publish(event: T): void;
  flush(): Promise<void>;
  observe(...types: string[]): AsyncGenerator<T>;
  listenerCount(type?: string): number;
  close(): void;
}
```

Observer streams are bounded (`bufferSize`, default 1024) with drop-oldest
semantics; dropped events are reported through the `onDropped` option.

## mcp

| Symbol | Notes |
| --- | --- |
| `MCPClient` | wraps the MCP SDK `Client`; `connect()`, `listTools(cursor?)`, `listAllTools()`, `callTool(name, args)`, `close()` |
| `stdioTransport(params)` | stdio transport factory |
| `streamableHttpTransport(url)` | Streamable HTTP transport factory |
| `ToolRegistry` | `registerTool(tool, handler)`, `registerZodTool(name, desc, schema, handler)`, `mountServer(name, client)`, `syncServerTools(name)`, `invoke(name, args)` |
| `InvokeResult` | `{ ok, toolName, output?, error? }` |
| protocol helpers | `parseMessage(raw)`, `encodeMessage(msg)`, `textContent(blocks)`, `MCP_METHOD`, `MCP_ERROR_CODE` |

Local tools are validated against the MCP `inputSchema` before the handler
runs; server tools are namespaced `<server>.<tool>` in the registry.

## agents

| Symbol | Notes |
| --- | --- |
| `Agent` | `run(input, signal?)` streaming, `runAndCollect(input)`, `bind(llm)` |
| `AgentSpec` | `id`, `model`, `instructions`, `temperature?`, `maxTokens?`, `tools?`, `maxToolRounds?` |
| `LLMClient` | `{ model: string; complete(req): AsyncIterable<LLMChunk> }` |
| `DeterministicLLM` | offline backend; understands `call: <tool> with: { ... }` |
| `LLMChunk` | `{ kind: "text" } | { kind: "tool-call" } | { kind: "done" }` |

## checkpoint

`CheckpointStore` persists `CheckpointData` (version 1) with atomic
tmp+rename writes. `snapshotRun(runId, graph, results)` builds a snapshot from
live scheduler state. Methods: `save`, `load`, `list`, `prune(keep)`, `clear`.

## stream

`BoundedQueue<T>(limit, onDrop?)`, `map`, `filter`, `batch(src, size, opts)`,
`merge(...sources)`, `collect(src)`, `withBackpressure(src, { highWaterMark })`.

## otel

`AuroraTracer.create(config)`, `startSpan`, `withSpan`, `shutdown`, and the
`AuroraSemConv` attribute-name constants (`aurora.run.id`, `aurora.task.id`,
`aurora.task.name`, `aurora.agent.id`, `aurora.tool.name`).

## Errors

Every error extends `AuroraError`, which carries a `retryable` flag the
scheduler honors. See `src/errors.ts` for the full hierarchy.
