import { createSdkMcpServer, tool, type McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import type { Ac2Tool } from "./ac2Tools.js";

export const MCP_SERVER_NAME = "ac2";
export const mcpToolName = (name: string) => `mcp__${MCP_SERVER_NAME}__${name}`;

/**
 * Wraps ac2 tools as an in-process MCP server. Results are JSON text; thrown errors become
 * `isError` results the model can read, instead of failing the whole turn.
 * No per-call timeout: `delegate` legitimately blocks for the length of a sub-agent run.
 */
export function toSdkMcpServer(tools: Ac2Tool[]): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({
    name: MCP_SERVER_NAME,
    version: "0.1.0",
    alwaysLoad: true,
    tools: tools.map((t) =>
      tool(t.name, t.description, t.shape, async (args) => {
        try {
          const result = await t.handler(args as never);
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
        } catch (err) {
          return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
        }
      }),
    ),
  });
}
