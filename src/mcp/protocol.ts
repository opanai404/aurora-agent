// ─────────────────────────────────────────────────────────────
// AURORA · MCP / JSON-RPC 2.0 protocol helpers
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import { ProtocolError } from "../errors.js";

export interface JsonRpcRequest {
  readonly jsonrpc: "2.0";
  readonly id: number | string;
  readonly method: string;
  readonly params?: unknown;
}

export interface JsonRpcNotification {
  readonly jsonrpc: "2.0";
  readonly method: string;
  readonly params?: unknown;
}

export interface JsonRpcErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export interface JsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: number | string;
  readonly result?: unknown;
  readonly error?: JsonRpcErrorObject;
}

export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse;

/** MCP method names used by the registry and client. */
export const MCP_METHOD = {
  INITIALIZE: "initialize",
  PING: "ping",
  TOOLS_LIST: "tools/list",
  TOOLS_CALL: "tools/call",
  NOTIFICATIONS_INITIALIZED: "notifications/initialized",
  ROOT_LIST: "roots/list",
} as const;

/**
 * JSON-RPC / MCP error codes. The four -326xx values are the JSON-RPC
 * standard; the -32xxx block is the MCP extension set.
 */
export const MCP_ERROR_CODE = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  REQUEST_TIMED_OUT: -32604,
  RESOURCE_TEMPORARY_UNAVAILABLE: -32001,
  RESOURCE_NOT_FOUND: -32002,
  RESOURCE_ALREADY_EXISTS: -32003,
} as const;

export type MCPErrorCode = (typeof MCP_ERROR_CODE)[keyof typeof MCP_ERROR_CODE];

// ── content blocks ───────────────────────────────────────────

export interface TextContent {
  readonly type: "text";
  readonly text: string;
}

export interface ImageContent {
  readonly type: "image";
  readonly data: string;
  readonly mimeType: string;
}

export interface ResourceContent {
  readonly type: "resource";
  readonly resource: {
    readonly uri: string;
    readonly mimeType?: string;
    readonly text?: string;
    readonly blob?: string;
  };
}

export type ContentBlock = TextContent | ImageContent | ResourceContent;

export interface CallToolResultShape {
  readonly content: readonly ContentBlock[];
  readonly isError?: boolean;
}

export function textBlock(text: string): TextContent {
  return { type: "text", text };
}

/** Concatenates every text block of a tool result. */
export function textContent(content: readonly ContentBlock[]): string {
  return content
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

// ── encode / decode ──────────────────────────────────────────

/** Serialize a message to its JSON-RPC wire form. */
export function encodeMessage(message: JsonRpcMessage): string {
  return JSON.stringify(message);
}

/**
 * Parse a JSON-RPC wire string into a typed message. Malformed JSON raises
 * a parse error; structurally ambiguous objects raise an invalid-request
 * error.
 */
export function parseMessage(raw: string): JsonRpcMessage {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ProtocolError(MCP_ERROR_CODE.PARSE_ERROR, "payload is not valid JSON");
  }
  if (!isRecord(data)) {
    throw new ProtocolError(MCP_ERROR_CODE.INVALID_REQUEST, "payload must be a JSON object");
  }

  if (typeof data.method === "string") {
    // Request (has id) or notification (no id).
    if ("id" in data) {
      if (!isValidId(data.id)) {
        throw new ProtocolError(MCP_ERROR_CODE.INVALID_REQUEST, "request id must be a string or number");
      }
      return { jsonrpc: "2.0", id: data.id, method: data.method, params: data.params };
    }
    return { jsonrpc: "2.0", method: data.method, params: data.params };
  }

  if ("id" in data) {
    if (!isValidId(data.id)) {
      throw new ProtocolError(MCP_ERROR_CODE.INVALID_REQUEST, "response id must be a string or number");
    }
    if ("error" in data) {
      const error = data.error;
      if (!isRecord(error) || typeof error.code !== "number" || typeof error.message !== "string") {
        throw new ProtocolError(
          MCP_ERROR_CODE.INVALID_REQUEST,
          "response error object must have numeric code and string message",
        );
      }
      return { jsonrpc: "2.0", id: data.id, error: { code: error.code, message: error.message, data: error.data } };
    }
    return { jsonrpc: "2.0", id: data.id, result: data.result };
  }

  throw new ProtocolError(
    MCP_ERROR_CODE.INVALID_REQUEST,
    "message is neither a request, notification, nor response",
  );
}

export function isRequest(message: JsonRpcMessage): message is JsonRpcRequest {
  return "method" in message && "id" in message;
}

export function isNotification(message: JsonRpcMessage): message is JsonRpcNotification {
  return "method" in message && !("id" in message);
}

export function isResponse(message: JsonRpcMessage): message is JsonRpcResponse {
  return !("method" in message);
}

export function isErrorResponse(message: JsonRpcResponse): boolean {
  return message.error !== undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidId(id: unknown): id is number | string {
  return typeof id === "number" || (typeof id === "string" && id.length > 0);
}
