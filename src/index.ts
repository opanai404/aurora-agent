// ─────────────────────────────────────────────────────────────
// AURORA · public entry point and host runtime
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

// core domain
export * from "./types.js";
export * from "./errors.js";
export * from "./config.js";

// graph
export * from "./graph/task.js";
export * from "./graph/graph.js";
export * from "./graph/scheduler.js";

// events
export * from "./events/bus.js";

// stream helpers
export * from "./stream/stream.js";

// MCP
export * from "./mcp/protocol.js";
export * from "./mcp/client.js";
export * from "./mcp/registry.js";

// agents
export * from "./agents/llm.js";
export * from "./agents/deterministic.js";
export * from "./agents/agent.js";

// checkpoint
export * from "./checkpoint/checkpoint.js";

// otel
export * from "./otel/tracing.js";

import type { AuroraEvent, SchedulerEvent, TaskSpec } from "./types.js";
import { AgentNotFoundError, AuroraError } from "./errors.js";
import { defaultConfig, loadConfig, type AuroraConfig, type AuroraInitOptions } from "./config.js";
import { Graph } from "./graph/graph.js";
import {
  Scheduler,
  type ExecutionContext,
  type RunOptions,
  type RunSummary,
} from "./graph/scheduler.js";
import { EventBus } from "./events/bus.js";
import { ToolRegistry } from "./mcp/registry.js";
import { Agent, type AgentSpec } from "./agents/agent.js";
import type { LLMClient } from "./agents/llm.js";
import { CheckpointStore } from "./checkpoint/checkpoint.js";
import { AuroraTracer } from "./otel/tracing.js";
import type { Task } from "./graph/task.js";

/**
 * The host runtime: one registry, one event bus, one checkpoint store, one
 * tracer, wired to a scheduler. Build agents and graphs, then `run` them.
 *
 * ```ts
 * const aurora = Aurora.create({ concurrency: 4 });
 * const agent = aurora.agent({ id: "researcher", model: "...", instructions: "..." });
 * const graph = new GraphBuilder()
 *   .addTask({ id: "a", name: "scrape", agent: "researcher" })
 *   .build();
 * const summary = await aurora.runAndCollect(graph);
 * ```
 */
export class Aurora {
  readonly config: AuroraConfig;
  readonly registry: ToolRegistry;
  readonly bus: EventBus<AuroraEvent>;
  readonly checkpoint?: CheckpointStore;
  readonly tracer: AuroraTracer;

  private readonly scheduler: Scheduler;
  private readonly agents = new Map<string, Agent>();

  constructor(config: AuroraInitOptions = {}) {
    const defaults = defaultConfig();
    this.config = {
      ...defaults,
      ...config,
      tracing: { ...defaults.tracing, ...config.tracing },
    };

    this.tracer = AuroraTracer.create(this.config.tracing);
    this.registry = new ToolRegistry({ tracer: this.tracer });
    this.bus = new EventBus<AuroraEvent>({ bufferSize: this.config.busBufferSize });

    if (this.config.checkpointDir !== undefined) {
      this.checkpoint = new CheckpointStore(this.config.checkpointDir);
    }

    this.scheduler = new Scheduler({
      executor: (task, context) => this.executeTask(task, context),
      concurrency: this.config.concurrency,
      defaultTimeoutMs: this.config.defaultTimeoutMs,
      defaultRetries: this.config.defaultRetries,
      retryBackoffMs: this.config.retryBackoffMs,
      checkpoint: this.checkpoint,
      tracer: this.tracer,
    });
  }

  static create(config: AuroraInitOptions = {}): Aurora {
    return new Aurora(config);
  }

  /** Build a runtime from the environment (`AURORA_*` variables). */
  static fromEnv(
    env: Readonly<Record<string, string | undefined>> = process.env as Readonly<
      Record<string, string | undefined>
    >,
  ): Aurora {
    return new Aurora(loadConfig(env));
  }

  /** Get or create an agent by id; the same id returns the same instance. */
  agent(spec: AgentSpec): Agent {
    const existing = this.agents.get(spec.id);
    if (existing !== undefined) return existing;
    const agent = new Agent(spec, { registry: this.registry, tracer: this.tracer });
    this.agents.set(spec.id, agent);
    return agent;
  }

  /** Register an agent and bind its LLM backend in one call. */
  registerAgent(spec: AgentSpec, llm: LLMClient): Agent {
    return this.agent(spec).bind(llm);
  }

  /**
   * Run a graph, streaming scheduler events. Every event is also published to
   * `aurora.bus`, so external observers (SSE gateways, dashboards) subscribe
   * there instead of consuming this stream.
   */
  async *run(graph: Graph, options: RunOptions = {}): AsyncGenerator<SchedulerEvent> {
    for await (const event of this.scheduler.run(graph, options)) {
      this.bus.publish(event);
      yield event;
    }
  }

  /** Run to completion and return the summary carried by `run.finished`. */
  async runAndCollect(graph: Graph, options: RunOptions = {}): Promise<RunSummary> {
    let summary: RunSummary | undefined;
    for await (const event of this.run(graph, options)) {
      if (event.type === "run.finished") {
        summary = {
          runId: event.runId,
          status: event.status,
          durationMs: event.durationMs,
          results: event.results,
        };
      }
    }
    if (summary === undefined) throw new AuroraError("run produced no run.finished event");
    return summary;
  }

  private async executeTask(task: Task, context: ExecutionContext): Promise<unknown> {
    if (task.spec.agent !== undefined) {
      const agent = this.agents.get(task.spec.agent);
      if (agent === undefined) throw new AgentNotFoundError(task.spec.agent);
      const outputs: string[] = [];
      for await (const event of agent.run(task.spec.input ?? {}, context.signal)) {
        this.bus.publish(event);
        if (event.type === "agent.finished") outputs.push(event.output);
      }
      return outputs.join("\n");
    }
    // A task without an agent passes its static payload straight through —
    // useful for cheap fan-out/join stages that hold pure data.
    return task.spec.input ?? null;
  }

  async shutdown(): Promise<void> {
    this.bus.close();
    await this.tracer.shutdown();
  }
}

export type { AgentSpec as AuroraAgentSpec, TaskSpec as AuroraTaskSpec };
