// ─────────────────────────────────────────────────────────────
// AURORA · agent runtime with a streaming tool-call loop
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import type { AgentEvent } from "../types.js";
import { AgentExecutionError, errorMessage } from "../errors.js";
import type { ChatMessage, LLMChunk, LLMClient, ToolCall, ToolDef } from "./llm.js";
import type { ToolRegistry } from "../mcp/registry.js";
import type { AuroraTracer } from "../otel/tracing.js";
import { AuroraSemConv } from "../otel/tracing.js";

export interface AgentSpec {
  readonly id: string;
  readonly model: string;
  /** System prompt; the agent obeys this and only this. */
  readonly instructions: string;
  readonly temperature?: number;
  readonly maxTokens?: number;
  /** Registry tool names this agent may call. Omitted/empty = every registered tool. */
  readonly tools?: readonly string[];
  /** Cap on tool-call rounds per run (guards against model loops). */
  readonly maxToolRounds?: number;
}

export interface AgentDeps {
  readonly registry: ToolRegistry;
  readonly llm?: LLMClient;
  readonly tracer?: AuroraTracer;
}

export interface AgentRunResult {
  readonly agentId: string;
  readonly output: string;
  readonly toolCalls: number;
}

/**
 * A stateless agent definition bound to a registry and an LLM backend.
 *
 * `run(input)` is the streaming tool-call loop:
 *
 *   1. Build the conversation (`system` instructions + `user` payload).
 *   2. Stream chunks from the LLM; text deltas become `agent.delta` events,
 *      tool-call chunks dispatch into the registry.
 *   3. Tool results are appended as `assistant`/`tool` turns and the loop
 *      repeats, bounded by `maxToolRounds`.
 *   4. A turn with no tool calls produces the final `agent.finished` event.
 *
 * The loop is stateful per invocation but the `Agent` object itself is
 * stateless, so one definition can back many concurrent tasks.
 */
export class Agent {
  readonly spec: AgentSpec;
  private readonly deps: AgentDeps;

  constructor(spec: AgentSpec, deps: AgentDeps) {
    this.spec = { maxToolRounds: 8, ...spec };
    this.deps = deps;
  }

  get id(): string {
    return this.spec.id;
  }

  /** Attach (or swap) the LLM backend. Useful for wiring a lazy runtime. */
  bind(llm: LLMClient): this {
    this.deps.llm = llm;
    return this;
  }

  async *run(input: Record<string, unknown>, signal?: AbortSignal): AsyncGenerator<AgentEvent> {
    const messages: ChatMessage[] = [
      { role: "system", content: this.spec.instructions },
      { role: "user", content: JSON.stringify(input, null, 2) },
    ];

    const tools = this.toolDefs();
    const maxRounds = this.spec.maxToolRounds ?? 8;
    let toolCalls = 0;

    for (let round = 0; round < maxRounds; round++) {
      assertAlive(signal);
      const chunks: LLMChunk[] = [];

      for await (const chunk of this.streamComplete(messages, tools, signal)) {
        chunks.push(chunk);
        if (chunk.kind === "text") {
          yield { type: "agent.delta", agentId: this.spec.id, content: chunk.text };
        } else if (chunk.kind === "tool-call") {
          yield {
            type: "agent.tool.start",
            agentId: this.spec.id,
            name: chunk.call.name,
            arguments: chunk.call.arguments,
          };
        }
      }

      const calls = chunks
        .filter((chunk): chunk is Extract<LLMChunk, { kind: "tool-call" }> => chunk.kind === "tool-call")
        .map((chunk) => chunk.call);

      if (calls.length === 0) {
        const output = chunks
          .filter((chunk): chunk is Extract<LLMChunk, { kind: "text" }> => chunk.kind === "text")
          .map((chunk) => chunk.text)
          .join("");
        yield { type: "agent.finished", agentId: this.spec.id, output };
        return;
      }

      toolCalls += calls.length;
      messages.push({ role: "assistant", content: "", toolCalls: calls });
      for (const call of calls) {
        assertAlive(signal);
        const result = await this.invokeTool(call);
        messages.push({
          role: "tool",
          content: JSON.stringify({ output: result.output ?? result.error }),
          toolCallId: call.id,
        });
        yield {
          type: "agent.tool.result",
          agentId: this.spec.id,
          name: call.name,
          output: result.output,
          error: result.error,
        };
      }
    }

    throw new AgentExecutionError(
      `agent "${this.spec.id}" exceeded ${maxRounds} tool-call rounds`,
    );
  }

  /** Convenience wrapper for callers that want the finished output only. */
  async runAndCollect(input: Record<string, unknown>, signal?: AbortSignal): Promise<AgentRunResult> {
    let output = "";
    let toolCalls = 0;
    for await (const event of this.run(input, signal)) {
      if (event.type === "agent.finished") output = event.output;
      if (event.type === "agent.tool.start") toolCalls++;
    }
    return { agentId: this.spec.id, output, toolCalls };
  }

  private toolDefs(): readonly ToolDef[] {
    const allowed = new Set(this.spec.tools ?? []);
    return this.deps.registry
      .list()
      .filter((tool) => allowed.size === 0 || allowed.has(tool.name));
  }

  private async *streamComplete(
    messages: ChatMessage[],
    tools: readonly ToolDef[],
    signal?: AbortSignal,
  ): AsyncIterable<LLMChunk> {
    if (this.deps.llm === undefined) {
      throw new AgentExecutionError(`agent "${this.spec.id}" has no LLM backend configured`);
    }
    const request = {
      model: this.spec.model,
      messages,
      tools: tools.length > 0 ? [...tools] : undefined,
      temperature: this.spec.temperature,
      maxTokens: this.spec.maxTokens,
    };
    for await (const chunk of this.deps.llm.complete(request)) {
      assertAlive(signal);
      yield chunk;
    }
  }

  private async invokeTool(call: ToolCall) {
    const span = this.deps.tracer?.startSpan("aurora.agent.tool", {
      [AuroraSemConv.TOOL_NAME]: call.name,
      [AuroraSemConv.AGENT_ID]: this.spec.id,
    });
    try {
      const result = await this.deps.registry.invoke(call.name, call.arguments);
      if (!result.ok && result.error !== undefined) {
        throw new Error(result.error);
      }
      return result;
    } catch (err) {
      return { ok: false, toolName: call.name, error: errorMessage(err) };
    } finally {
      span?.end();
    }
  }
}

function assertAlive(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new AgentExecutionError("agent run aborted by signal");
  }
}
