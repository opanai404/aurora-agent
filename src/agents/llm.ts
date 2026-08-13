// ─────────────────────────────────────────────────────────────
// AURORA · LLM client interface
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import type { Tool } from "@modelcontextprotocol/sdk/types.js";

/** Tool advertisement sent to the model (MCP `Tool` shape). */
export type ToolDef = Tool;

export type ChatRole = "system" | "user" | "assistant" | "tool";

export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

export type ChatMessage =
  | { readonly role: "system"; readonly content: string }
  | { readonly role: "user"; readonly content: string }
  | { readonly role: "assistant"; readonly content: string; readonly toolCalls?: readonly ToolCall[] }
  | { readonly role: "tool"; readonly content: string; readonly toolCallId: string };

export interface TokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface ChatRequest {
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  readonly tools?: readonly ToolDef[];
  readonly temperature?: number;
  readonly maxTokens?: number;
}

/** A chunk of a streaming model response. */
export type LLMChunk =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "tool-call"; readonly call: ToolCall }
  | { readonly kind: "done"; readonly usage?: TokenUsage };

/**
 * Provider-agnostic streaming completion interface.
 *
 * Aurora never talks to a vendor SDK directly: anything that implements
 * `LLMClient` — an OpenAI-compatible endpoint, a self-hosted gateway, or the
 * bundled {@link DeterministicLLM} — can back an {@link Agent}. The contract
 * is deliberately small so the tool-call loop in `Agent.run` is the only place
 * that assembles requests and consumes chunks.
 */
export interface LLMClient {
  readonly model: string;
  complete(request: ChatRequest): AsyncIterable<LLMChunk>;
}

/** Cursor-safe tool-call id generator, e.g. `call_1f9a2b3c`. */
let callCounter = 0;
export function newToolCallId(): string {
  callCounter += 1;
  return `call_${Date.now().toString(36)}${callCounter.toString(36)}`;
}
