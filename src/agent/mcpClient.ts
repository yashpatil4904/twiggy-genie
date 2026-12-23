import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ToolSpec } from "./llm.ts";

export interface ToolResult {
  ok: boolean;
  data: any;
}

export interface ToolBox {
  list(): Promise<ToolSpec[]>;
  call(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  close(): Promise<void>;
}

/** Genie reaches Twiggy only through the MCP server, with the signed-in user's token. */
export async function connectMcp(url: string, token: string): Promise<ToolBox> {
  const client = new Client({ name: "genie", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
  );
  const { tools } = await client.listTools();
  return {
    async list() {
      return tools.map((t) => {
        const { $schema, ...parameters } = t.inputSchema as Record<string, unknown>;
        return { type: "function", function: { name: t.name, description: t.description, parameters } };
      });
    },
    async call(name, args) {
      try {
        const result: any = await client.callTool({ name, arguments: args });
        const text = result.content?.[0]?.text ?? "";
        if (!result.isError) return { ok: true, data: result.structuredContent ?? JSON.parse(text) };
        try {
          return { ok: false, data: JSON.parse(text) };
        } catch {
          return { ok: false, data: { error: "TOOL_ERROR", message: text } };
        }
      } catch (error) {
        return { ok: false, data: { error: "TOOL_ERROR", message: (error as Error).message } };
      }
    },
    close: () => client.close(),
  };
}
