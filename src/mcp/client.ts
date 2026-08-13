// ─────────────────────────────────────────────────────────────
// AURORA · MCP client (thin wrapper over the SDK)
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import {
  Client,
  type ClientOptions,
  type ClientTransport,
} from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  type StdioServerParameters,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";

export interface MCPClientConfig {
  /** Client identity sent in the `initialize` handshake. */
  name: string;
  version: string;
  transport: ClientTransport;
  /** Per-request timeout for `listTools` / `callTool`. */
  requestTimeoutMs?: number;
  capabilities?: ClientOptions["capabilities"];
}

export interface ListToolsPage {
  readonly tools: readonly Tool[];
  readonly nextCursor?: string;
}

/**
 * A minimal, typed facade over the MCP TypeScript SDK `Client`.
 *
 * The SDK owns transport negotiation, JSON-RPC framing, and request
 * correlation; Aurora owns the tool-fleet concerns on top: paginated listing,
 * call-timeout handling, and the connection lifecycle that the
 * {@link ToolRegistry} drives during server sync.
 */
export class MCPClient {
  private readonly client: Client;
  private connected = false;

  constructor(private readonly config: MCPClientConfig) {
    this.client = new Client(
      { name: config.name, version: config.version },
      {
        capabilities: config.capabilities ?? { tools: {} },
      },
    );
  }

  get isConnected(): boolean {
    return this.connected;
  }

  async connect(): Promise<void> {
    if (this.connected) return;
    await this.client.connect(this.config.transport);
    this.connected = true;
  }

  async ping(): Promise<void> {
    await this.connect();
    await this.client.ping();
  }

  /** List one page of tools (page size is decided by the server). */
  async listTools(cursor?: string): Promise<ListToolsPage> {
    await this.connect();
    const page = await this.client.listTools({ cursor }, { timeout: this.config.requestTimeoutMs ?? 30_000 });
    return { tools: page.tools, nextCursor: page.nextCursor };
  }

  /** Paginate through every tool the server exposes. */
  async listAllTools(): Promise<Tool[]> {
    const tools: Tool[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.listTools(cursor);
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    return tools;
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    options: { requestTimeoutMs?: number } = {},
  ): Promise<CallToolResult> {
    await this.connect();
    const timeout = options.requestTimeoutMs ?? this.config.requestTimeoutMs ?? 30_000;
    return await this.client.callTool({ name, arguments: args }, { timeout });
  }

  async close(): Promise<void> {
    if (!this.connected) return;
    await this.client.close();
    this.connected = false;
  }
}

// ── transport factories ──────────────────────────────────────

/** Spawn an MCP server over stdio (child-process transport). */
export function stdioTransport(params: StdioServerParameters): StdioClientTransport {
  return new StdioClientTransport(params);
}

/** Connect to an MCP server over Streamable HTTP. */
export function streamableHttpTransport(url: string): StreamableHTTPClientTransport {
  return new StreamableHTTPClientTransport(new URL(url));
}
