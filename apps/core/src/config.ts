/**
 * 运行时配置，全部来自环境变量（默认值见下）。
 * key 一律走环境变量，不进配置文件（设计文档 §8）。
 */
export interface AppConfig {
  /** 模型 provider：当前骨架内置 "mock"，后续扩展见 providers/。 */
  provider: string;
  /** 模型名（传给 provider）。 */
  model: string;
  /** OpenAI 兼容端点等场景的 baseURL。 */
  baseUrl?: string;
  /** API key 所在的环境变量名（不直接放 key 值）。 */
  apiKeyEnvName?: string;
  /** WS 服务监听地址。 */
  host: string;
  port: number;
  /** 核心数据库路径（会话 + checkpoint）。 */
  dbPath: string;
}

/** 默认数据库位置：~/.agent-platform/agent.db */
export const DEFAULT_DB_PATH = "~/.agent-platform/agent.db";

/** 读环境变量并给出默认值。 */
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