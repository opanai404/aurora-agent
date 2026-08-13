# Aurora — MCP-native multi-agent orchestration

<p align="center"><img src="assets/logo.svg" width="520" alt="Aurora logo">

<p align="center">
  <a href="https://opanai404.github.io/aurora-agent/"><img src="https://img.shields.io/badge/▶_try_the_live_demo-22D3EE?style=for-the-badge&logoColor=white" alt="Try the live demo"></a>
</p>

<p align="center">
  <a href="https://opanai404.github.io/aurora-agent/"><img src="assets/og.png" width="720" alt="aurora-agent demo preview"></a>
</p></p>

**MCP-native multi-agent orchestration for autonomous systems**

[![Live demo](https://img.shields.io/badge/live_demo-DAG_viewer-22D3EE?style=flat&logoColor=white)](https://opanai404.github.io/aurora-agent/)
[![License](https://img.shields.io/github/license/opanai404/aurora-agent?style=flat&logo=github&logoColor=white&color=22D3EE)](LICENSE)
[![Version](https://img.shields.io/github/v/release/opanai404/aurora-agent?style=flat&label=version&color=22D3EE)](https://github.com/opanai404/aurora-agent/releases)
[![Language](https://img.shields.io/github/languages/top/opanai404/aurora-agent?style=flat&logo=typescript&logoColor=white&color=22D3EE)](.)
[![Bun](https://img.shields.io/badge/Bun-1.2%2B-22D3EE?style=flat&logo=bun&logoColor=white)](.)
[![MCP](https://img.shields.io/badge/MCP-native-22D3EE?style=flat)](.)
[![OpenTelemetry](https://img.shields.io/badge/OpenTelemetry-ready-22D3EE?style=flat&logo=opentelemetry&logoColor=white)](.)

---

## What it is

Aurora is a graph-based orchestration framework for fleets of LLM agents,
built natively on the Model Context Protocol. You declare a **DAG of tasks**,
Aurora **schedules** them with bounded concurrency, retries, and timeouts, and
it streams every lifecycle event over a typed bus so dashboards, SSE gateways,
and tests observe the same run. The MCP tool boundary is the tool boundary:
local handlers and remote MCP servers coexist in one namespaced registry, and
each run is **checkpointed** so work resumes instead of restarting.

It targets **TypeScript on the Bun runtime** — async generators for streaming,
no Node compatibility layer, zero-config bundling.

## Why it matters

Single-agent scaffolding does not scale to the workloads that actually ship:
parallel research pipelines, fan-in/join post-processing, human-in-the-loop
gates, and retried tool calls against flaky MCP servers. Most orchestration
frameworks reinvent one of three hard problems — dependency scheduling, event
observability, or state persistence — and glue MCP in as an afterthought.

Aurora treats all three as first-class: an immutable validated DAG feeds an
incremental scheduler, every transition is a typed event on a bounded bus, and
progress is a versioned snapshot you can resume. MCP is not a bolt-on — tool
schemas, dispatch, and validation all speak MCP's `Tool` shape. The result is
small enough to trace end to end and observable enough to trust in production.

## Key features

- **DAG scheduling** — `GraphBuilder` with cycle detection and a deterministic
  topological order; `Scheduler` with bounded concurrency, per-task timeouts,
  exponential-backoff retries, abort signals, and transitive skipping when an
  upstream task fails.
- **Typed event bus** — a closed discriminated union of `SchedulerEvent` /
  `AgentEvent`, multicast to `run()` consumers and SSE observers through
  per-consumer bounded queues (drop-oldest under overload, never a stall).
- **MCP-native tooling** — a `ToolRegistry` that mounts MCP servers (stdio and
  Streamable HTTP), namespaces their tools, validates arguments against the
  `inputSchema`, and hosts local handlers; zod schemas compile to MCP schemas
  via `z.toJSONSchema`.
- **Streaming agent loop** — provider-agnostic `LLMClient` interface, a real
  tool-call loop bounded by `maxToolRounds`, and `DeterministicLLM` for
  offline demos and tests.
- **Checkpointing** — atomic snapshots (tmp + rename), versioned codec, run
  listing/pruning, and scheduler resume that skips completed work on the same
  `runId`.
- **OpenTelemetry** — `aurora.*`-namespaced spans around task execution and
  tool invocation, exported over OTLP/HTTP or console, with ratio sampling.
- **Streaming helpers** — `map`, `filter`, `batch`, `merge`,
  `withBackpressure`, and a bounded async queue shared by the bus.

## Architecture

```
 host app · agents · graph specs · stream consumers
        │ TaskSpecs + edges
        ▼
 ┌─────────────────────┐                ┌─────────────────────┐
 │       graph         │                │       events        │
 │ GraphBuilder · Task │                │  EventBus · observe │
 │ topo sort · cycles  │                │  bounded queue      │
 └──────────┬──────────┘                └──────────▲──────────┘
            │ topological order                    │ publish
            ▼                                      │
 ┌─────────────────────┐                ┌──────────┴──────────┐
 │     scheduler       │                │  task + agent       │
 │ concurrency · retry │───────────────▶│  events stream      │
 │ timeout · resume    │    events      │  (AsyncIterable)    │
 └──────────┬──────────┘                └─────────────────────┘
            │ execute Task
            ▼
 ┌─────────────────────┐                ┌─────────────────────┐
 │       agents        │                │        mcp          │
 │  Agent · LLMClient  │───────────────▶│   ToolRegistry      │
 │  tool-call loop     │      tools     │  local · MCP servers│
 └─────────────────────┘                └──────────┬──────────┘
                                                   ▼
                                    stdio / streamable-HTTP MCP servers
 ┌─────────────────────┐    ┌─────────────────────┐
 │     checkpoint      │    │        otel         │
 │  atomic snapshots   │    │  spans · OTLP/console│
 └─────────────────────┘    └─────────────────────┘
```

The `graph` module owns topology, the `scheduler` module owns execution, the
`events` module owns observability, `mcp` owns the tool fleet, `agents` owns
the LLM loop, `checkpoint` owns persistence, and `otel` owns tracing. See
[docs/architecture.md](docs/architecture.md).

## Quickstart

```sh
bun install
bun run typecheck     # strict tsc --noEmit over src/tests/examples/scripts
bun run test          # vitest suite
bun run lint          # eslint flat config
bun run fmt           # prettier
bun run build         # dist/ bundle + .d.ts declarations
bun run examples/dag-pipeline.ts   # offline end-to-end demo
bun run examples/sse-gateway.ts    # SSE gateway on :8080/events
```

A minimal program:

```ts
import { Aurora, GraphBuilder, DeterministicLLM } from "aurora-agent";

const aurora = Aurora.create({ concurrency: 4, checkpointDir: ".aurora" });

aurora.registry.registerTool(
  { name: "lookup", description: "Resolve a key", inputSchema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] } },
  async (args) => `value-of-${args.key}`,
);
aurora.registerAgent(
  { id: "researcher", model: "your-model", instructions: "Gather facts." },
  new DeterministicLLM("your-model"), // offline; swap in your real LLMClient
);

const graph = new GraphBuilder()
  .addTask({ id: "a", name: "research", agent: "researcher", input: { prompt: 'call: lookup with: { "key": "x" }' } })
  .addTask({ id: "b", name: "report", agent: "researcher", input: { prompt: "summarize" } })
  .addDependency("a", "b")
  .build();

const summary = await aurora.runAndCollect(graph);
console.log(summary.status, summary.results);
await aurora.shutdown();
```

Full walkthroughs live in [docs/getting-started.md](docs/getting-started.md).

## Benchmarks

Single-run micro-benchmarks from `scripts/bench.ts` on Apple Silicon (bun
1.2.10). Values are raw wall-clock milliseconds as emitted by the script.
Illustrative only — measure on your own hardware before quoting.

| Benchmark | Setup | Result |
| --- | --- | --- |
| DAG throughput, chain of 200 tasks | concurrency 16, no-op executor, 10 runs | ~49 ms |
| Diamond DAG, 1,000 nodes | concurrency 8, no-op executor | ~53 ms |
| EventBus publish | 1,000,000 events, 32 listeners | ~833 ms |
| ToolRegistry invoke | 50,000 calls, validated local handler | ~4,000 ms |
| CheckpointStore.save | 5,000 task results, 20 saves | ~18 ms |

## Project layout

```
aurora-agent/
├── src/
│   ├── index.ts            # Aurora runtime + public surface
│   ├── types.ts            # domain types + event vocabulary
│   ├── errors.ts           # typed error hierarchy (retryable flag)
│   ├── config.ts           # defaults + AURORA_* env parsing
│   ├── graph/              # task, graph builder, scheduler
│   ├── events/             # typed bounded event bus
│   ├── mcp/                # JSON-RPC protocol, MCP client, tool registry
│   ├── agents/             # LLM interface, deterministic backend, agent loop
│   ├── checkpoint/         # atomic run snapshots
│   ├── otel/               # OpenTelemetry tracer + conventions
│   └── stream/             # async-stream helpers + bounded queue
├── tests/                  # vitest: unit + integration suites
├── examples/               # dag-pipeline.ts, sse-gateway.ts
├── docs/                   # architecture, getting-started, design, observability, api/reference
├── scripts/                # build.ts, bench.ts
├── .github/workflows/      # matrix CI (lint / typecheck / test / build)
├── Dockerfile · .dockerignore
├── Makefile                # build / test / lint / fmt / clean / bench
└── package.json · tsconfig.json · vitest.config.ts · eslint.config.js
```

## Roadmap

- [x] **v0.1 core** — DAG scheduler, typed event bus, MCP tool registry,
  streaming agent loop, checkpointing, OTel tracing.
- [ ] **Distributed execution** — queue-backed workers and multi-process
  partition of a DAG.
- [ ] **Human-in-the-loop gates** — approval edges that pause the run for a
  review decision.
- [ ] **Aurora as an MCP server** — expose graph/tool lifecycle to other
  orchestrators over MCP.
- [ ] **Cost & token accounting** — per-task usage attributed to runs.
- [ ] **Persistent checkpoint backends** — SQLite and S3-compatible stores.

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the
development setup, PR flow, and conventions; [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
applies to all interaction.

## License

MIT © 2026 [hrniu](https://github.com/opanai404). See [LICENSE](LICENSE).
