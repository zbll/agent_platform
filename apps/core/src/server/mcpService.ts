import type { PersistedMcpServer } from "../config";
import { McpManager, type McpServerStatus } from "../mcp/manager";

/**
 * MCP 连接与配置管理：连接/重连、状态查询。
 * 工具注册后通过回调通知 runtime 重建图（让新工具绑定给模型）。
 */
export class McpService {
  private readonly manager = new McpManager();
  /** 当前生效的 MCP server 配置（持久化 / 设置页回填用）。 */
  cfg: Record<string, PersistedMcpServer> = {};

  constructor(private readonly onToolsChanged: () => void) {}

  /**
   * 启动时连接配置里的 server；失败不影响服务启动。
   *
   * @param servers 服务名 → stdio 配置；空对象表示不连接。
   */
  async connectIfNeeded(servers?: Record<string, PersistedMcpServer>): Promise<void> {
    this.cfg = servers ?? {};
    if (!servers || Object.keys(servers).length === 0) return;
    await this.manager.connectAll(servers).catch(() => undefined);
    if (this.manager.registeredToolNames().length > 0) this.onToolsChanged();
  }

  /**
   * 应用新配置：断开旧连接 → 连接新 server → 注册工具 → 通知重建图。
   *
   * @param servers 服务名 → stdio 配置。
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
    this.cfg = { servers };
    this.manager.close();
    const statuses = await this.manager.connectAll(servers);
    this.onToolsChanged();
    return statuses;
  }

  /**
   * 各 server 连接状态。
   *
   * @returns `mcp.list` 的数据源。
   */
  list(): McpServerStatus[] {
    return this.manager.statuses();
  }
}
