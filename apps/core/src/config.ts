/**
 * 运行时配置：全部来自环境变量（骨架阶段不做配置文件，见 roadmap "M2 剩余：配置化 config.toml"）。
 *
 * 配置读取集中在同一个函数里，所有下游（provider 工厂、WS 服务、数据库路径）都从
 * {loadConfig} 的结果取数；新增配置项只需在这里加一个环境变量映射 + 默认值。
 *
 * API key 一律走环境变量、不进配置文件/代码/提交（安全要求，见 AGENTS.md）：
 * - 默认从 `AGENT_API_KEY` 读；
 * - 需要换变量名时用 `AGENT_API_KEY_ENV`（比如不同 provider 各持一个 key）。
 */

/** 运行期配置快照（一次 loadConfig 的产物，结构上是 plain object）。 */
export interface AppConfig {
  /**
   * 模型 provider 名，决定工厂用哪个实现：
   * `mock` / `openai-compatible` / `anthropic` / `ollama`。
   */
  provider: string;
  /** 模型名（透传给 provider，如 `deepseek-chat`、`mock-default`）。 */
  model: string;
  /** OpenAI 兼容端点等场景的 baseURL（如 `https://api.deepseek.com`）。 */
  baseUrl?: string;
  /**
   * API key 所在的环境变量名（**只存名字，不存 key 值本身**）。
   * 默认 `AGENT_API_KEY`，可用 `AGENT_API_KEY_ENV` 覆盖。
   */
  apiKeyEnvName?: string;
  /** WS 服务监听地址。骨架默认仅回环 `127.0.0.1`（安全边界，见 architecture.md）。 */
  host: string;
  /** WS 服务监听端口，合法范围 0–65535。 */
  port: number;
  /** 核心数据库路径（会话索引 + checkpoint 共用一个 sqlite 文件）。 */
  dbPath: string;
}

/** 默认数据库位置：`~/.agent-platform/agent.db`（目录不存在会自动创建）。 */
export const DEFAULT_DB_PATH = "~/.agent-platform/agent.db";

/**
 * 从环境变量装载配置，未设置时用默认值。
 *
 * @param env 环境变量快照（默认 `process.env`，测试可传入自定义对象隔离）。
 * @returns 规范化后的 {AppConfig}。
 * @throws 当 `AGENT_PORT` 不是 0–65535 的整数时抛错（提前暴露手滑的配置）。
 *
 * @example
 * ```ts
 * // AGENT_MODEL_PROVIDER=openai-compatible AGENT_MODEL_NAME=deepseek-chat
 * // AGENT_BASE_URL=https://api.deepseek.com AGENT_API_KEY=sk-xxx bun run core
 * const cfg = loadConfig(); // provider="openai-compatible", model="deepseek-chat", ...
 * ```
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const port = Number(env.AGENT_PORT ?? 8765);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`AGENT_PORT 非法: ${env.AGENT_PORT}`);
  }
  return {
    provider: env.AGENT_MODEL_PROVIDER ?? "mock",
    model: env.AGENT_MODEL_NAME ?? "mock-default",
    baseUrl: env.AGENT_BASE_URL,
    apiKeyEnvName: env.AGENT_API_KEY_ENV ?? "AGENT_API_KEY",
    host: env.AGENT_HOST ?? "127.0.0.1",
    port,
    dbPath: env.AGENT_DB_PATH ?? DEFAULT_DB_PATH,
  };
}