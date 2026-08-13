// ─────────────────────────────────────────────────────────────
// AURORA · example: SSE gateway on Bun.serve
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────
//
// Run:  bun run examples/sse-gateway.ts
//
// Exposes the Aurora event bus as a Server-Sent Events endpoint. A DAG runs on
// a timer; every scheduler/agent event is pushed to the bus, and each SSE
// client observes the same stream through a bounded queue. This is the same
// wiring a production gateway would use for live orchestration dashboards.

import { Aurora, DeterministicLLM, GraphBuilder, type AuroraEvent } from "../src/index.js";

const PORT = Number(process.env.PORT ?? 8080);

const aurora = Aurora.create({
  concurrency: 4,
  tracing: { enabled: false },
});

// Minimal tool the researcher can call.
aurora.registry.registerTool(
  {
    name: "probe",
    description: "Probe a service and return latency",
    inputSchema: {
      type: "object",
      properties: { service: { type: "string" } },
      required: ["service"],
    },
  },
  async (args) => ({ latencyMs: 12 + Math.round(Math.random() * 40), service: args.service }),
);

aurora.registerAgent(
  { id: "researcher", model: "deterministic/research", instructions: "Probe the services." },
  new DeterministicLLM("deterministic/research"),
);
aurora.registerAgent(
  { id: "reporter", model: "deterministic/report", instructions: "Write the summary." },
  new DeterministicLLM("deterministic/report"),
);

function buildGraph() {
  return new GraphBuilder()
    .addTask({
      id: "probe-a",
      name: "probe api-a",
      agent: "researcher",
      input: { prompt: 'call: probe with: { "service": "api-a" }' },
    })
    .addTask({
      id: "probe-b",
      name: "probe api-b",
      agent: "researcher",
      input: { prompt: 'call: probe with: { "service": "api-b" }' },
    })
    .addTask({
      id: "summary",
      name: "write summary",
      agent: "reporter",
      input: { prompt: "summarize the probe results" },
    })
    .addEdges([
      ["probe-a", "summary"],
      ["probe-b", "summary"],
    ])
    .build();
}

/** Convert an async iterable of Aurora events into an SSE ReadableStream. */
function sse(events: AsyncIterable<AuroraEvent>): ReadableStream<Uint8Array> {
  return new ReadableStream({
    async start(controller) {
      try {
        for await (const event of events) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
        }
      } catch (err) {
        controller.enqueue(new TextEncoder().encode(`event: error\ndata: ${String(err)}\n\n`));
      } finally {
        controller.close();
      }
    },
  });
}

const server = Bun.serve({
  port: PORT,
  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return Response.json({ ok: true, uptime: process.uptime() });
    }

    if (url.pathname === "/events") {
      // Each client gets its own bounded observer stream.
      const stream = aurora.bus.observe();
      request.signal.addEventListener("abort", () => {
        // Client disconnect: close the observer so its buffer is released.
        void stream.return?.(undefined);
      });
      return new Response(sse(stream), {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        },
      });
    }

    return Response.json({ error: "not found" }, { status: 404 });
  },
});

console.log(`aurora SSE gateway listening on http://localhost:${server.port}/events`);

// Run the DAG on an interval so the stream has traffic.
async function tick(): Promise<void> {
  try {
    await aurora.runAndCollect(buildGraph());
  } catch (err) {
    console.error("pipeline failed:", err);
  }
}
void tick();
setInterval(() => void tick(), 30_000);
