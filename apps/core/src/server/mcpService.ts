import type { PersistedMcpServer } from "../config";
import { McpManager, type McpServerStatus } from "../mcp/manager";

/** 规范化配置后比较：未写 type/enabled 与显式默认值等价。 */
function canonicalServer(cfg: PersistedMcpServer): string {
  return JSON.stringify({
    type: cfg.type ?? (cfg.url ? "http" : "stdio"),
    enabled: cfg.enabled !== false,
    command: cfg.command ?? null,
    args: cfg.args ?? null,
    env: cfg.env ?? null,
    url: cfg.url ?? null,
    headers: cfg.headers ?? null,
  });
}

/**
 * MCP 连接与配置管理：连接/重连、状态查询。
 * 工具注册后通过回调通知 runtime 重建图（让新工具绑定给模型）。
 */
export class McpService {
  private readonly manager = new McpManager();
  /** 当前生效的 MCP server 配置（含项目级 .mcp.json，设置页回填用）。 */
  cfg: Record<string, PersistedMcpServer> = {};
  /** 需要写回 config.toml 的部分（未改动的项目级服务不复制进来）。 */
  private persisted: Record<string, PersistedMcpServer> = {};

  /**
   * @param onToolsChanged 工具变化后重建图的回调。
   * @param project 项目级 `.mcp.json` 服务（用于标注来源与避免重复落盘）。
   */
  constructor(
    private readonly onToolsChanged: () => void,
    private readonly project: Record<string, PersistedMcpServer> = {},
  ) {}

  /**
   * 启动时连接配置里的 server；失败不影响服务启动。
   *
   * @param servers 服务名 → 配置（已合并项目级与用户配置）。
   */
  async connectIfNeeded(servers?: Record<string, PersistedMcpServer>): Promise<void> {
    this.cfg = servers ?? {};
    this.persisted = this.toPersisted(this.cfg);
    if (!servers || Object.keys(servers).length === 0) return;
    await this.manager.connectAll(servers).catch(() => undefined);
    if (this.manager.registeredToolNames().length > 0) this.onToolsChanged();
  }

  /**
   * 应用新配置：断开旧连接 → 连接新 server → 注册工具 → 通知重建图。
   *
   * @param servers 服务名 → 配置（设置页提交的完整列表）。
   * @param taskRunning 是否有任务正在运行（有则拒绝调整）。
   * @returns 各 server 的连接状态。
   * @throws 有任务运行时抛错。
   */
  async apply(
    servers: Record<string, PersistedMcpServer>,
    taskRunning: boolean,
  ): Promise<McpServerStatus[]> {
    if (taskRunning) {
      throw new Error("有任务正在运行，请完成或取消后再调整 MCP 服务");
    }
    this.cfg = servers;
    this.persisted = this.toPersisted(servers);
    this.manager.close();
    const statuses = await this.manager.connectAll(servers);
    this.onToolsChanged();
    return statuses.map((s) => this.withSource(s));
  }

  /**
   * 各 server 连接状态。
   *
   * @returns `mcp.list` 的数据源。
   */
  list(): McpServerStatus[] {
    return this.manager.statuses().map((s) => this.withSource(s));
  }

  /**
   * 需要写回 `config.toml` 的 MCP 配置。
   *
   * @returns 未改动的项目级服务已被排除。
   */
  persistedServers(): Record<string, PersistedMcpServer> {
    return this.persisted;
  }

  private withSource(status: McpServerStatus): McpServerStatus {
    const cfg = this.cfg[status.name];
    const projectCfg = this.project[status.name];
    const source =
      projectCfg && cfg && canonicalServer(cfg) !== canonicalServer(projectCfg) ? "config" : undefined;
    return {
      ...status,
      source: projectCfg ? (source ?? "project") : "config",
    };
  }

  private toPersisted(
    servers: Record<string, PersistedMcpServer>,
  ): Record<string, PersistedMcpServer> {
    const out: Record<string, PersistedMcpServer> = {};
    for (const [name, cfg] of Object.entries(servers)) {
      const projectCfg = this.project[name];
      // 项目级服务未被修改时不写入用户配置，避免把 .mcp.json 冻结进 config.toml。
      if (projectCfg && canonicalServer(cfg) === canonicalServer(projectCfg)) continue;
      out[name] = cfg;
    }
    return out;
  }
}
