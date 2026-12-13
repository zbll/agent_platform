/**
 * 测试用最小 MCP echo server（stdio）：仅供 MCP 集成测试，不随产品配置下发。
 *
 * 用法见 `apps/core/test/mcp.test.ts`；提供单个工具 `echo(text)`：原样回显。
 *
 * 注意：stdout 是 MCP 协议通道，日志一律写到 stderr。
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const server = new Server({ name: "echo-mcp", version: "0.1.0" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "echo",
      description: "原样回显传入的文本，用于验证 MCP 链路。",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const text = String(req.params.arguments?.text ?? "");
  return { content: [{ type: "text", text: `echo: ${text}` }] };
});

await server.connect(new StdioServerTransport());
console.error("[mcp-echo] 已就绪");