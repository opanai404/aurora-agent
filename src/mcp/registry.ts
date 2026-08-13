// ─────────────────────────────────────────────────────────────
// AURORA · tool registry
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import { z } from "zod";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { MCPClient } from "./client.js";
import { textContent } from "./protocol.js";
import {
  DuplicateToolError,
  errorMessage,
  ToolArgumentError,
  ToolNotFoundError,
  ToolServerNotMountedError,
} from "../errors.js";
import { AuroraSemConv, type AuroraTracer } from "../otel/tracing.js";
import { SpanStatusCode } from "@opentelemetry/api";

/** Executes a local tool. Return value becomes the tool's `output`. */
export type ToolHandler = (
  args: Record<string, unknown>,
  context: ToolContext,
) => unknown | Promise<unknown>;

export interface ToolContext {
  readonly tool: Tool;
}

export interface InvokeResult {
  readonly ok: boolean;
  readonly toolName: string;
  readonly output?: unknown;
  readonly error?: string;
}

interface RegisteredTool {
  readonly key: string;
  readonly tool: Tool;
  readonly handler?: ToolHandler;
  readonly server?: string;
  readonly serverToolName?: string;
}

export interface ToolRegistryOptions {
  tracer?: AuroraTracer;
}

/**
 * The single name→handler table the agent runtime dispatches through.
 *
 * Two kinds of tools coexist under one namespace:
 *
 * - **Local tools** registered with `registerTool` / `registerZodTool` and a
 *   TypeScript handler.
 * - **Server tools** surfaced by a mounted {@link MCPClient}; their registry
 *   key is namespaced `<server>.<toolName>` so two servers exposing
 *   `get_weather` do not collide, while `invoke` strips the prefix back to the
 *   name the wire protocol expects.
 *
 * Every local invocation is validated against the MCP `inputSchema` (required
 * fields plus scalar types) before the handler runs.
 */
export class ToolRegistry {
  private readonly tools = new Map<string, RegisteredTool>();
  private readonly servers = new Map<string, MCPClient>();

  constructor(private readonly options: ToolRegistryOptions = {}) {}

  /** Register a local tool with an MCP-shaped `Tool` definition. */
  registerTool(tool: Tool, handler: ToolHandler): this {
    if (this.tools.has(tool.name)) throw new DuplicateToolError(tool.name);
    this.tools.set(tool.name, { key: tool.name, tool, handler });
    return this;
  }

  /**
   * Register a local tool from a zod schema. The schema is compiled to an MCP
   * `inputSchema` via `z.toJSONSchema`, so the tool is indistinguishable from
   * a server tool to remote clients.
   */
  registerZodTool(
    name: string,
    description: string,
    schema: z.ZodType,
    handler: ToolHandler,
  ): this {
    const tool: Tool = {
      name,
      description,
      inputSchema: z.toJSONSchema(schema) as unknown as Tool["inputSchema"],
    };
    return this.registerTool(tool, handler);
  }

  /** Associate an MCP server (its tools are synced lazily). */
  mountServer(serverName: string, client: MCPClient): this {
    this.servers.set(serverName, client);
    return this;
  }

  /**
   * Fetch every tool from a mounted server and register it under the
   * `<server>.<tool>` namespace. Returns how many tools were loaded.
   */
  async syncServerTools(
    serverName: string,
    progress?: (loaded: number, total: number) => void,
  ): Promise<number> {
    const client = this.servers.get(serverName);
    if (client === undefined) throw new ToolServerNotMountedError(serverName);

    const tools = await client.listAllTools();
    let loaded = 0;
    for (const tool of tools) {
      const key = `${serverName}.${tool.name}`;
      this.tools.set(key, { key, tool, server: serverName, serverToolName: tool.name });
      loaded++;
      progress?.(loaded, tools.length);
    }
    return loaded;
  }

  mountedServers(): string[] {
    return [...this.servers.keys()];
  }

  list(): readonly Tool[] {
    return [...this.tools.values()].map((entry) => entry.tool);
  }

  /** Only tools matching a predicate, e.g. `(t) => t.name.startsWith("weather")`. */
  listWhere(predicate: (tool: Tool) => boolean): readonly Tool[] {
    return this.list().filter(predicate);
  }

  names(): string[] {
    return [...this.tools.keys()];
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  get count(): number {
    return this.tools.size;
  }

  unregister(name: string): boolean {
    return this.tools.delete(name);
  }

  /**
   * Dispatch a tool by name. Local tools are validated and executed in-process
   * under a tracing span; server tools are forwarded over MCP. Handlers never
   * throw to the caller — failures are folded into `InvokeResult.ok = false`.
   */
  async invoke(name: string, args: Record<string, unknown>, context?: ToolContext): Promise<InvokeResult> {
    const entry = this.tools.get(name);
    if (entry === undefined) throw new ToolNotFoundError(name, this.mountedServers());

    if (entry.handler !== undefined) {
      const validated = validateAgainstSchema(entry.tool.inputSchema, args);
      const span = this.options.tracer?.startSpan("aurora.tool.invoke", {
        [AuroraSemConv.TOOL_NAME]: name,
      });
      try {
        const output = await entry.handler(validated, context ?? { tool: entry.tool });
        span?.setStatus({ code: SpanStatusCode.OK });
        return { ok: true, toolName: name, output };
      } catch (err) {
        span?.recordException(err);
        span?.setStatus({ code: SpanStatusCode.ERROR });
        return { ok: false, toolName: name, error: errorMessage(err) };
      } finally {
        span?.end();
      }
    }

    const client = this.servers.get(entry.server!);
    if (client !== undefined && entry.serverToolName !== undefined) {
      const result = await client.callTool(entry.serverToolName, args);
      const text = textContent(result.content);
      return { ok: !result.isError, toolName: name, output: result.isError ? undefined : text, error: result.isError ? text : undefined };
    }

    throw new ToolNotFoundError(name, this.mountedServers());
  }
}

/**
 * Structural validation against an MCP JSON schema: required fields must be
 * present and scalar/collection types must match. The validated object is
 * returned (a shallow copy), so handlers cannot mutate caller state.
 */
function validateAgainstSchema(
  schema: Tool["inputSchema"] | undefined,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (schema === undefined || schema.type !== "object") return { ...(args ?? {}) };

  const properties = (schema.properties ?? {}) as Record<
    string,
    { type?: string; default?: unknown }
  >;
  const out: Record<string, unknown> = { ...(args ?? {}) };

  for (const key of schema.required ?? []) {
    if (!(key in out)) {
      throw new ToolArgumentError(`missing required argument "${key}"`);
    }
  }

  for (const [key, value] of Object.entries(out)) {
    const property = properties[key];
    if (property === undefined) continue; // extra args pass through
    const expected = property.type;
    if (expected === undefined) continue;

    const actual =
      Array.isArray(value) ? "array"
      : value === null ? "null"
      : typeof value;
    if (expected !== actual) {
      if (expected === "number" && typeof value === "string" && value.trim() !== "") {
        out[key] = Number(value); // lenient coercion for numeric strings
        continue;
      }
      throw new ToolArgumentError(
        `argument "${key}" must be a ${expected}, got ${actual}`,
      );
    }
  }
  return out;
}
