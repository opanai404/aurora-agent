// ─────────────────────────────────────────────────────────────
// AURORA · OpenTelemetry tracing
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import { trace, type Attributes, type Span, SpanStatusCode } from "@opentelemetry/api";
import { TraceIdRatioBasedSampler } from "@opentelemetry/core";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { Resource } from "@opentelemetry/resources";
import { BatchSpanProcessor, ConsoleSpanExporter } from "@opentelemetry/sdk-trace-base";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";
import type { TracingConfig } from "../config.js";
import type { RunId } from "../types.js";
import type { NodeId } from "../types.js";

/**
 * Custom attribute names under the `aurora.*` extension namespace.
 * Values are deliberately flat strings so any trace backend indexes them.
 */
export const AuroraSemConv = {
  RUN_ID: "aurora.run.id",
  TASK_ID: "aurora.task.id",
  TASK_NAME: "aurora.task.name",
  TASK_ATTEMPT: "aurora.task.attempt",
  AGENT_ID: "aurora.agent.id",
  TOOL_NAME: "aurora.tool.name",
} as const;

export interface TracerOptions {
  readonly enabled: boolean;
  readonly serviceName: string;
  readonly serviceVersion: string;
  readonly exporterEndpoint?: string;
  readonly sampleRatio: number;
}

/**
 * Thin wrapper over the OpenTelemetry JS tracer that Aurora threads through
 * the scheduler, registry, and agent loop.
 *
 * When tracing is disabled — or before any exporter is reachable — the
 * underlying `@opentelemetry/api` tracer is a no-op, so `startSpan` /
 * `withSpan` are safe to call unconditionally with negligible overhead.
 */
export class AuroraTracer {
  private constructor(
    private readonly tracer: ReturnType<typeof trace.getTracer>,
    private readonly provider?: NodeTracerProvider,
  ) {}

  /** Build a tracer from a tracing config; disabled configs yield a no-op. */
  static create(config: TracingConfig): AuroraTracer {
    if (!config.enabled) return new AuroraTracer(trace.getTracer("aurora"), undefined);

    const resource = new Resource({
      [ATTR_SERVICE_NAME]: config.serviceName,
      [ATTR_SERVICE_VERSION]: config.serviceVersion,
    });

    const provider = new NodeTracerProvider({
      resource,
      // The provider defaults to always-on sampling; only set a ratio sampler
      // when the config asks for probabilistic tracing.
      sampler:
        config.sampleRatio < 1 ? new TraceIdRatioBasedSampler(config.sampleRatio) : undefined,
    });

    // Always keep a console export for local debugging; add OTLP when an
    // endpoint is configured.
    provider.addSpanProcessor(new BatchSpanProcessor(new ConsoleSpanExporter()));
    if (config.exporterEndpoint !== undefined) {
      const exporter = new OTLPTraceExporter({ url: config.exporterEndpoint });
      provider.addSpanProcessor(new BatchSpanProcessor(exporter));
    }

    provider.register();
    return new AuroraTracer(trace.getTracer(config.serviceName, config.serviceVersion), provider);
  }

  /** Start a span; callers are responsible for `setStatus` and `end`. */
  startSpan(name: string, attributes?: Attributes): Span {
    return this.tracer.startSpan(name, { attributes });
  }

  /**
   * Run `fn` under a span, recording exceptions and status automatically.
   * The span is ended before the promise settles.
   */
  async withSpan<T>(name: string, attributes: Attributes, fn: () => Promise<T>): Promise<T> {
    const span = this.startSpan(name, attributes);
    try {
      const result = await fn();
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (err) {
      span.recordException(err as Error);
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw err;
    } finally {
      span.end();
    }
  }

  /** Attribute helper used by the scheduler and registry. */
  taskAttributes(runId: RunId, taskId: NodeId, taskName: string): Attributes {
    return {
      [AuroraSemConv.RUN_ID]: runId,
      [AuroraSemConv.TASK_ID]: taskId,
      [AuroraSemConv.TASK_NAME]: taskName,
    };
  }

  async shutdown(): Promise<void> {
    await this.provider?.shutdown();
  }
}
