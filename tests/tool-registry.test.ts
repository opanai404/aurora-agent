// ─────────────────────────────────────────────────────────────
// AURORA · tool registry tests
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { ToolRegistry } from "../src/mcp/registry.js";
import type { MCPClient } from "../src/mcp/client.js";
import { DuplicateToolError, ToolArgumentError, ToolNotFoundError } from "../src/errors.js";

const echo: Tool = {
  name: "echo",
  description: "Echo a string",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
  },
};

describe("ToolRegistry", () => {
  it("registers a local tool and invokes its handler", async () => {
    const registry = new ToolRegistry();
    registry.registerTool(echo, async (args) => `echo:${args.text}`);

    const result = await registry.invoke("echo", { text: "hi" });
    expect(result.ok).toBe(true);
    expect(result.output).toBe("echo:hi");
  });

  it("validates required arguments before running the handler", async () => {
    const registry = new ToolRegistry();
    const handler = vi.fn(async () => "unused");
    registry.registerTool(echo, handler);

    await expect(registry.invoke("echo", {})).rejects.toThrow(ToolArgumentError);
    expect(handler).not.toHaveBeenCalled();
  });

  it("rejects arguments whose type does not match the schema", async () => {
    const registry = new ToolRegistry();
    registry.registerTool(echo, async () => "unused");
    await expect(registry.invoke("echo", { text: 42 })).rejects.toThrow(/must be a string/);
  });

  it("coerces numeric strings into numbers for number-typed fields", async () => {
    const registry = new ToolRegistry();
    registry.registerTool(
      {
        name: "roll",
        description: "roll a die",
        inputSchema: { type: "object", properties: { sides: { type: "number" } } },
      },
      async (args) => `d${args.sides}`,
    );
    const result = await registry.invoke("roll", { sides: "6" });
    expect(result.output).toBe("d6");
  });

  it("rejects duplicate local tool names", () => {
    const registry = new ToolRegistry();
    registry.registerTool(echo, async () => "a");
    expect(() => registry.registerTool(echo, async () => "b")).toThrow(DuplicateToolError);
  });

  it("supports registerZodTool with schema compilation", async () => {
    const registry = new ToolRegistry();
    registry.registerZodTool(
      "clamp",
      "clamp a value between bounds",
      z.object({ value: z.number(), min: z.number(), max: z.number() }),
      async (args) => Math.min(Math.max(args.value as number, args.min as number), args.max as number),
    );

    const tool = registry.list().find((t) => t.name === "clamp");
    expect(tool).toBeDefined();
    expect(tool!.inputSchema?.type).toBe("object");
    expect(tool!.inputSchema?.required).toEqual(["value", "min", "max"]);

    const result = await registry.invoke("clamp", { value: 42, min: 0, max: 10 });
    expect(result.output).toBe(10);
  });

  it("namespaces server tools and forwards calls to the MCP client", async () => {
    const registry = new ToolRegistry();
    const server = new FakeMCPClient(["get_weather"]);
    registry.mountServer("weather", server as unknown as MCPClient);

    const loaded = await registry.syncServerTools("weather");
    expect(loaded).toBe(1);
    expect(registry.has("weather.get_weather")).toBe(true);
    expect(registry.has("get_weather")).toBe(false);

    const result = await registry.invoke("weather.get_weather", { city: "SF" });
    expect(result.ok).toBe(true);
    expect(result.output).toBe("text-block:SF");
    expect(server.calls).toEqual([["get_weather", { city: "SF" }]]);
  });

  it("reports server tool failures via InvokeResult.ok=false", async () => {
    const registry = new ToolRegistry();
    const server = new FakeMCPClient(["boom"], { fail: true });
    registry.mountServer("s", server as unknown as MCPClient);
    await registry.syncServerTools("s");

    const result = await registry.invoke("s.boom", {});
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/exploded/);
  });

  it("throws ToolNotFoundError for unknown tools and lists mounted servers", async () => {
    const registry = new ToolRegistry();
    registry.mountServer("s", new FakeMCPClient([]) as unknown as MCPClient);
    await expect(registry.invoke("nope", {})).rejects.toThrow(ToolNotFoundError);
    await expect(registry.invoke("nope", {})).rejects.toThrow(/s/); // server named in message
  });

  it("throws when syncing a server that was never mounted", async () => {
    const registry = new ToolRegistry();
    await expect(registry.syncServerTools("ghost")).rejects.toThrow(/ghost/);
  });

  it("list() and unregister() maintain the visible surface", async () => {
    const registry = new ToolRegistry();
    registry.registerTool(echo, async () => "a");
    expect(registry.names()).toEqual(["echo"]);
    expect(registry.count).toBe(1);
    expect(registry.unregister("echo")).toBe(true);
    expect(registry.count).toBe(0);
    expect(registry.unregister("echo")).toBe(false);
  });
});

/** Minimal stand-in for an MCP client, sufficient for registry dispatch. */
class FakeMCPClient {
  calls: Array<[string, Record<string, unknown>]> = [];

  constructor(
    private readonly toolNames: string[],
    private readonly fail = false,
  ) {}

  async listAllTools(): Promise<Tool[]> {
    return this.toolNames.map((name) => ({
      name,
      description: name,
      inputSchema: { type: "object" },
    }));
  }

  async callTool(name: string, args: Record<string, unknown>) {
    this.calls.push([name, args]);
    return this.fail
      ? { content: [{ type: "text", text: "server exploded" }], isError: true }
      : { content: [{ type: "text", text: `text-block:${String(args.city ?? "x")}` }] };
  }
}
