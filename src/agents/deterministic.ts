// ─────────────────────────────────────────────────────────────
// AURORA · deterministic LLM backend (offline demos + tests)
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import type { ChatMessage, ChatRequest, LLMChunk, LLMClient, ToolCall } from "./llm.js";
import { newToolCallId } from "./llm.js";

/**
 * A fully deterministic `LLMClient` for offline demos, examples, and tests.
 * No network, no randomness, no provider dependency.
 *
 * It understands one convention in the final user message:
 *
 * ```
 * call: <toolName> with: { "key": "value" }
 * ```
 *
 * When the requested tool is advertised in `request.tools`, it emits a single
 * `tool-call` chunk so the {@link Agent} tool-call loop executes it and feeds
 * the result back. Any other prompt resolves to a short echo reply. Use it to
 * walk a DAG end to end in CI; never wire it to production traffic.
 */
export class DeterministicLLM implements LLMClient {
  constructor(
    readonly model: string,
    private readonly seed: string = "Aurora",
  ) {}

  async *complete(request: ChatRequest): AsyncIterable<LLMChunk> {
    const lastUser = [...request.messages].reverse().find((m) => m.role === "user");
    const prompt = lastUser?.content ?? "";

    const directive = parseDirective(prompt);
    const toolAvailable = directive !== undefined && request.tools?.some((t) => t.name === directive.tool);
    const alreadyCalled = hasCalled(request.messages, directive?.tool);
    if (toolAvailable && !alreadyCalled) {
      const call: ToolCall = {
        id: newToolCallId(),
        name: directive!.tool,
        arguments: directive!.args,
      };
      yield { kind: "tool-call", call };
      yield { kind: "done", usage: { inputTokens: estimateTokens(prompt), outputTokens: 0 } };
      return;
    }

    const reply = `${this.seed} · ${request.model} resolved "${truncate(prompt, 72)}"`;
    yield { kind: "text", text: reply };
    yield {
      kind: "done",
      usage: { inputTokens: estimateTokens(prompt), outputTokens: estimateTokens(reply) },
    };
  }
}

/**
 * A tool is considered already called when any prior assistant turn requested
 * it. This keeps the deterministic loop terminating: the first round emits the
 * call, the second round (after the tool result is appended) echoes text.
 */
function hasCalled(messages: readonly ChatMessage[], tool?: string): boolean {
  if (tool === undefined) return false;
  return messages.some(
    (message) =>
      message.role === "assistant" &&
      (message.toolCalls ?? []).some((call) => call.name === tool),
  );
}

interface Directive {
  readonly tool: string;
  readonly args: Record<string, unknown>;
}

const DIRECTIVE_PATTERN = /\bcall:\s*([\w.-]+)\b(?:\s+with:\s*(\{.*\}))?/s;

/** Parses `call: <tool> with: { ...json... }` from a prompt. */
export function parseDirective(prompt: string): Directive | undefined {
  const match = DIRECTIVE_PATTERN.exec(prompt);
  if (match === null) return undefined;
  const tool = match[1]!;
  const rawArgs = match[2];
  if (rawArgs === undefined) return { tool, args: {} };
  try {
    const parsed = JSON.parse(rawArgs) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return { tool, args: parsed as Record<string, unknown> };
    }
  } catch {
    // malformed JSON after `with:` — treat as an echo, do not crash the loop
  }
  return { tool, args: {} };
}

/** Rough word-based token estimate used only for the `usage` bookkeeping. */
export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function truncate(text: string, length: number): string {
  return text.length <= length ? text : `${text.slice(0, length - 1)}…`;
}
