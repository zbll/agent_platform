import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { z } from "zod";
import { registerTool, unregisterTool } from "../tools/registry";
import type { PersistedMcpServer } from "../config";

// MCP 客户端管理器：把配置文件里的 `[mcp.servers]` / 项目级 `.mcp.json`
// 逐个连接（stdio / streamable HTTP / SSE），把各 server 的远端 tool 拉平注册进工具注册表。
//
// 设计要点：
// - 工具命名 `服务名_工具名`，避免与内置工具撞名；参数用宽松 record schema
//   （schema 详情由远端 server 校验），风险默认 medium（走审批）；
// - 断开（close）时反注册其全部工具，并把 client 清理掉；
// - 每个 server 独立连接，单个失败不影响其余。

/** 建立连接的最长等待时间；远端不可达时尽快给出错误。 */
const CONNECT_TIMEOUT_MS = 30_000;

/** 服务的对外状态（`mcp.list` 的 data；`config` 供设置页回填）。 */
export interface McpServerStatus {
  name: string;
  status: "connected" | "error" | "disabled";
  tools: number;
  error?: string;
  config?: PersistedMcpServer;
  /** 配置来源：项目级 `.mcp.json` 或用户配置。 */
  source?: "config" | "project";
}

/**
 * 按配置创建传输层。
 *
 * @param cfg 单个 MCP 服务配置。
 * @returns SDK 传输实例。
 * @throws 缺少 command/url 或 URL 非法时抛错。
 */
function buildTransport(cfg: PersistedMcpServer): Transport {
  const type = cfg.type ?? (cfg.url ? "http" : "stdio");
  if (type === "stdio") {
    return new StdioClientTransport({
      command: cfg.command ?? "bun",
      args: cfg.args,
      env: cfg.env,
    });
  }
  if (!cfg.url) throw new Error(`${type} 传输缺少 url`);
  let url: URL;
  try {
    url = new URL(cfg.url);
  } catch {
    throw new Error(`MCP URL 非法: ${cfg.url}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`MCP URL 仅支持 http/https: ${cfg.url}`);
  }
  const options = cfg.headers ? { requestInit: { headers: cfg.headers } } : undefined;
  return type === "sse"
    ? new SSEClientTransport(url, options)
    : new StreamableHTTPClientTransport(url, options);
}

export class McpManager {
  private readonly clients = new Map<string, Client>();
  /** 已注册工具名 → 所属 server 名。 */
  private readonly ownership = new Map<string, string>();
  /** 最近一次 connectAll 的状态（含失败细节）。 */
  private readonly lastStatus = new Map<string, McpServerStatus>();
  /** 各 server 的原始配置（供设置页回填）。 */
  private readonly configs = new Map<string, PersistedMcpServer>();

  /**
   * 逐个连接配置里的 server，单个失败不中断整体。
   *
   * @param servers 服务名 → stdio 配置。
   * @returns 每个 server 的连接状态（含失败原因与配置回填信息）。
   */
  async connectAll(servers: Record<string, PersistedMcpServer>): Promise<McpServerStatus[]> {
    const statuses: McpServerStatus[] = [];
    for (const [name, cfg] of Object.entries(servers)) {
      this.configs.set(name, cfg);
      // 停用的服务：不连接、不注册工具，仅记录状态供设置页展示。
      if (cfg.enabled === false) {
        const st: McpServerStatus = { name, status: "disabled", tools: 0, config: cfg };
        statuses.push(st);
        this.lastStatus.set(name, st);
        continue;
      }
      try {
        await this.connect(name, cfg);
        statuses.push({ name, status: "connected", tools: this.toolCount(name), config: cfg });
      } catch (err) {
        statuses.push({
          name,
          status: "error",
          tools: 0,
          config: cfg,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      this.lastStatus.set(name, statuses[statuses.length - 1]);
    }
    return statuses;
  }

  /**
   * 各 server 当前状态（含启动失败的服务及其错误、配置）。
   *
   * @returns 连接状态列表。
   */
  statuses(): McpServerStatus[] {
    const map = new Map(this.lastStatus);
    for (const name of this.clients.keys()) {
      map.set(name, { name, status: "connected", tools: this.toolCount(name), config: this.configs.get(name) });
    }
    return [...map.values()];
  }

  /**
   * 全部已注册的 MCP 工具名（供回滚/统计）。
   *
   * @returns 工具名数组。
   */
  registeredToolNames(): string[] {
    return [...this.ownership.keys()];
  }

  /**
   * 断开全部连接，并反注册其拉进来的工具。
   */
  close(): void {
    for (const name of this.ownership.keys()) unregisterTool(name);
    this.ownership.clear();
    for (const client of this.clients.values()) {
      try {
        client.close();
      } catch {
        // 连接未必建立成功，忽略
      }
    }
    this.clients.clear();
    this.lastStatus.clear();
    this.configs.clear();
  }

  private toolCount(server: string): number {
    return [...this.ownership.values()].filter((s) => s === server).length;
  }

  private async connect(name: string, cfg: PersistedMcpServer): Promise<void> {
    const transport = buildTransport(cfg);
    const client = new Client({ name: "agent-platform-core", version: "0.1.0" });
    await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
    try {
      const { tools } = await client.listTools();
      for (const t of tools) {
        const toolName = `${name}_${t.name}`;
        registerTool({
          name: toolName,
          description: t.description ?? `MCP 工具（${name}/${t.name}）`,
          // 参数详情由远端 server 校验；宽松 record 让模型仍能按 description 传参
          schema: z.record(z.string(), z.unknown()),
          risk: "medium",
          run: async (args) => {
            const res = await client.callTool({
              name: t.name,
              arguments: (args ?? {}) as Record<string, unknown>,
            });
            const content = Array.isArray(res.content)
              ? (res.content as { type?: string; text?: string }[])
              : [];
            const text =
              content
                .filter((c) => c?.type === "text")
                .map((c) => c.text ?? "")
                .join("\n") || JSON.stringify(res);
            if (res.isError) throw new Error(text);
            return { ok: true, text };
          },
        });
        this.ownership.set(toolName, name);
      }
      this.clients.set(name, client);
    } catch (err) {
      // 拉取/注册失败：回收已注册的一部分并关闭连接
      for (const [toolName, server] of this.ownership) {
        if (server === name) {
          unregisterTool(toolName);
          this.ownership.delete(toolName);
        }
      }
      try {
        client.close();
      } catch {
        // ignore
      }
      throw err;
    }
  }
}