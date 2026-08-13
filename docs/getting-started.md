<!-- ────────────────────────────────────────────────────────────
  AURORA · getting started
  SPDX-License-Identifier: MIT
  ──────────────────────────────────────────────────────────── -->

# Getting Started

Aurora runs on the **Bun** runtime (>= 1.2). It has no Node.js support in
0.1.x.

## Install

```sh
bun add aurora-agent
```

You will almost certainly want an LLM backend and the MCP SDK next to it; the
SDK is already a dependency of Aurora, so connecting to MCP servers needs no
extra installs.

## The four building blocks

Every Aurora program is four things: a **runtime**, **agents**, **tools**, and
a **graph**.

```ts
import { Aurora, GraphBuilder, DeterministicLLM } from "aurora-agent";

// 1. Runtime: one registry, one event bus, one checkpoint store, one tracer.
const aurora = Aurora.create({ concurrency: 4, checkpointDir: ".aurora" });

// 2. Tools: local handlers or mounted MCP servers.
aurora.registry.registerTool(
  {
    name: "lookup",
    description: "Resolve a key to its value",
    inputSchema: {
      type: "object",
      properties: { key: { type: "string" } },
      required: ["key"],
    },
  },
  async (args) => store.get(args.key),
);

// 3. Agents: an id, a model, and instructions.
const researcher = aurora.registerAgent(
  {
    id: "researcher",
    model: "your-model",
    instructions: "Gather facts using the lookup tool.",
    tools: ["lookup"],
  },
  // DeterministicLLM is for offline demos; swap in your real LLMClient.
  new DeterministicLLM("your-model"),
);

// 4. Graph: tasks and the edges between them.
const graph = new GraphBuilder()
  .addTask({
    id: "gather",
    name: "gather facts",
    agent: "researcher",
    input: { prompt: 'call: lookup with: { "key": "api-latency" }' },
  })
  .addTask({
    id: "report",
    name: "write report",
    agent: "researcher",
    input: { prompt: "summarize" },
  })
  .addDependency("gather", "report")
  .build();

const summary = await aurora.runAndCollect(graph);
console.log(summary.status, summary.results);
await aurora.shutdown();
```

Run it with `bun run your-script.ts`. The full working version is in
[`examples/dag-pipeline.ts`](../examples/dag-pipeline.ts).

## Connecting MCP servers

Mount an MCP server and sync its tools; they are namespaced as
`<server>.<tool>` in the registry.

```ts
import { MCPClient, stdioTransport } from "aurora-agent";

const server = new MCPClient({
  name: "weather-client",
  version: "0.1.0",
  transport: stdioTransport({ command: "npx", args: ["-y", "@modelcontextprotocol/server-weather"] }),
});
aurora.registry.mountServer("weather", server);
await aurora.registry.syncServerTools("weather", (loaded, total) =>
  console.log(`synced ${loaded}/${total}`),
);

// Agents can now call "weather.getForecast".
```

`streamableHttpTransport(url)` connects to Streamable HTTP servers the same
way.

## Observing the run

Subscribe to the bus, or consume the stream directly:

```ts
const unsubscribe = aurora.bus.subscribe("task.succeeded", (event) => {
  console.log(`task ${event.taskId} finished in ${event.durationMs}ms`);
});

// Or stream over SSE — see examples/sse-gateway.ts for a complete gateway.
for await (const event of aurora.run(graph)) {
  /* ... */
}
unsubscribe();
```

## Checkpointing and resume

With a `checkpointDir` configured, every run persists progress. Re-run with
the same `runId` to skip completed work:

```ts
import { newRunId } from "aurora-agent";

const runId = newRunId();
await aurora.runAndCollect(graph, { runId }); // full run
await aurora.runAndCollect(graph, { runId }); // instant: everything succeeded
```

Snapshots are plain JSON under `.aurora/`; prune old ones with
`aurora.checkpoint.prune(keep)`.

## Configuration

Pass a config object to `Aurora.create`, or read the environment:

| Env var | Default | Meaning |
| --- | --- | --- |
| `AURORA_CONCURRENCY` | `8` | Max parallel tasks |
| `AURORA_DEFAULT_TIMEOUT_MS` | `60000` | Per-task budget |
| `AURORA_DEFAULT_RETRIES` | `2` | Extra attempts |
| `AURORA_RETRY_BACKOFF_MS` | `250` | Base backoff |
| `AURORA_BUS_BUFFER_SIZE` | `1024` | Observer buffer size |
| `AURORA_CHECKPOINT_DIR` | unset | Enable snapshots at this path |
| `AURORA_TRACING_ENABLED` | `true` | OTel on/off |
| `AURORA_SAMPLE_RATIO` | `1.0` | Trace sampling ratio |
| `AURORA_OTEL_EXPORTER_ENDPOINT` | unset | OTLP/HTTP endpoint |
| `AURORA_SERVICE_NAME` | `aurora` | OTel service name |

`Aurora.fromEnv()` builds a runtime from these.

## Next steps

- Read the [architecture](architecture.md) and [design](design.md) docs.
- See [observability.md](observability.md) for the span vocabulary.
- Run the examples: `bun run examples/dag-pipeline.ts`.
