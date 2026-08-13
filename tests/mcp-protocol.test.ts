// ─────────────────────────────────────────────────────────────
// AURORA · MCP JSON-RPC protocol tests
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import { describe, expect, it } from "vitest";
import {
  encodeMessage,
  isNotification,
  isRequest,
  isResponse,
  MCP_ERROR_CODE,
  MCP_METHOD,
  parseMessage,
  textBlock,
  textContent,
} from "../src/mcp/protocol.js";
import { ProtocolError } from "../src/errors.js";

describe("MCP protocol", () => {
  it("round-trips a request through encode/parse", () => {
    const request = { jsonrpc: "2.0" as const, id: 1, method: MCP_METHOD.TOOLS_LIST };
    expect(parseMessage(encodeMessage(request))).toEqual(request);
    expect(isRequest(request)).toBe(true);
  });

  it("round-trips a notification (no id)", () => {
    const notification = {
      jsonrpc: "2.0" as const,
      method: MCP_METHOD.NOTIFICATIONS_INITIALIZED,
      params: { protocolVersion: "2025-06-18" },
    };
    const parsed = parseMessage(encodeMessage(notification));
    expect(parsed).toEqual(notification);
    expect(isNotification(notification)).toBe(true);
    expect(isRequest(notification)).toBe(false);
  });

  it("round-trips a response with result and with error", () => {
    const ok = { jsonrpc: "2.0" as const, id: 7, result: { tools: [] } };
    expect(parseMessage(encodeMessage(ok))).toEqual(ok);
    expect(isResponse(ok)).toBe(true);

    const err = {
      jsonrpc: "2.0" as const,
      id: 8,
      error: { code: MCP_ERROR_CODE.INVALID_PARAMS, message: "bad params" },
    };
    const parsed = parseMessage(encodeMessage(err));
    expect(parsed).toEqual(err);
  });

  it("rejects non-JSON payloads with a parse error", () => {
    expect(() => parseMessage("not json {")).toThrow(ProtocolError);
    expect(() => parseMessage("not json {")).toThrow(/JSON/);
  });

  it("rejects structurally ambiguous payloads with an invalid-request error", () => {
    expect(() => parseMessage(JSON.stringify([1, 2, 3]))).toThrow(/object/);
    expect(() => parseMessage(JSON.stringify(42))).toThrow(/object/);
  });

  it("rejects an object that is neither request nor response", () => {
    expect(() => parseMessage(JSON.stringify({ hello: "world" }))).toThrow(/neither/i);
  });

  it("rejects invalid response error objects", () => {
    expect(() =>
      parseMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: "x", message: 1 } })),
    ).toThrow(ProtocolError);
  });

  it("distinguishes response types", () => {
    const withResult = parseMessage(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }));
    const withError = parseMessage(
      JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -1, message: "m" } }),
    );
    expect(isResponse(withResult)).toBe(true);
    expect(isResponse(withError)).toBe(true);
  });

  it("exposes the standard error code table", () => {
    expect(MCP_ERROR_CODE.PARSE_ERROR).toBe(-32700);
    expect(MCP_ERROR_CODE.INVALID_REQUEST).toBe(-32600);
    expect(MCP_ERROR_CODE.METHOD_NOT_FOUND).toBe(-32601);
    expect(MCP_ERROR_CODE.INTERNAL_ERROR).toBe(-32603);
  });

  it("joins text content blocks", () => {
    const blocks = [
      textBlock("first"),
      textBlock("second"),
      { type: "image", data: "x", mimeType: "png" } as const,
    ];
    expect(textContent(blocks)).toBe("first\nsecond");
  });
});
