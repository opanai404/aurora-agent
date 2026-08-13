# Changelog

All notable changes to Aurora are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versioning follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-08-13

Initial release of the Aurora orchestration core.

### Added

- **DAG scheduler** (`src/graph/`) — `GraphBuilder` with cycle detection and a
  deterministic Kahn topological order; `Scheduler` with bounded concurrency,
  per-task timeout, exponential-backoff retries, abort signals, and transitive
  skipping of dependents when an upstream task fails permanently.
- **Typed event bus** (`src/events/`) — discriminated-union `SchedulerEvent` /
  `AgentEvent` vocabulary, per-type and wildcard subscriptions, async listeners,
  and bounded per-observer queues exposed as `AsyncGenerator` streams for SSE
  consumption.
- **MCP integration** (`src/mcp/`) — JSON-RPC 2.0 encode/decode helpers with MCP
  error codes, an `MCPClient` built on `@modelcontextprotocol/sdk` (stdio and
  streamable-HTTP transports), and a `ToolRegistry` that mounts MCP servers,
  registers local handlers, and validates arguments against the MCP
  `inputSchema` (plus a `zod` convenience overload).
- **Agent runtime** (`src/agents/`) — `Agent` with a streaming tool-call loop,
  a provider-agnostic `LLMClient` interface, and `DeterministicLLM` for offline
  demos and tests.
- **Checkpointing** (`src/checkpoint/`) — atomic snapshot store (tmp file +
  rename) with versioned JSON codec, run listing/pruning, and scheduler resume
  that skips already-succeeded tasks on the same `runId`.
- **OpenTelemetry** (`src/otel/`) — `AuroraTracer` with OTLP + console
  exporters, custom `aurora.*` span attributes, and `withSpan` helpers wired
  into task execution and tool invocation.
- **Streaming helpers** (`src/stream/`) — `map`, `filter`, `batch`, `merge`,
  `collect`, `withBackpressure`, and a bounded async queue reused by the event
  bus.
- **Examples** — `examples/dag-pipeline.ts` (offline DAG) and
  `examples/sse-gateway.ts` (Bun.serve streaming scheduler events over SSE).
- **CI** — matrix workflow (lint / typecheck / test across Bun 1.2.2 and
  1.2.10 on Linux and macOS), plus Dockerfile, Makefile, and editor/tooling
  configs.

### Notes

- Requires Bun >= 1.2. No Node.js support in 0.1.x.
- `DeterministicLLM` is intended for offline use; it performs no model calls.
