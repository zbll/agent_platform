/**
 * 运行时配置：环境变量为准，另支持 `~/.agent-platform/config.toml` 持久化。
 *
 * 读取顺序（前高后低，均可按需覆盖）：
 * - 环境变量显式设置（process.env）最高优先；
 * - 配置文件 `[model]` 字段（设置页写入）次之；
 * - 内置默认值兜底。
 *
 * 安全要求：**API key 永不落盘**——配置文件只存 provider / model / base_url /
 * api_key_env（环境变量名），key 本身只存在于环境变量，或在设置页填写后注入
 * 运行时内存（不回写文件）。
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";

/** 运行期配置快照（一次 loadConfig/applyConfig 的产物）。 */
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
  /** WS 服务监听地址。默认仅回环（安全边界）。 */
  host: string;
  /** WS 服务监听端口，合法范围 0–65535。 */
  port: number;
  /** 核心数据库路径（会话索引 + checkpoint 共用一个 sqlite 文件）。 */
  dbPath: string;
}

/** 持久化的 `[model]` 段（与 AppConfig 中可写回磁盘的子集对应）。 */
export interface PersistedModel {
  provider?: string;
  model?: string;
  base_url?: string;
  api_key_env?: string;
}

/** 单个 MCP server 配置（`[mcp.servers.<name>]`，v1 仅 stdio）。 */
export interface PersistedMcpServer {
  type?: "stdio";
  /** 启动命令（如 `bun`）。 */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}

/** `[mcp]` 段：servers 是一个 name → 配置 的映射。 */
export interface PersistedMcp {
  servers?: Record<string, PersistedMcpServer>;
}

/** 配置文件顶层结构：`[model]` + `[mcp]` 两个段。 */
export interface PersistedConfig {
  model?: PersistedModel;
  mcp?: PersistedMcp;
}

/** 默认数据库位置：`~/.agent-platform/agent.db`。 */
export const DEFAULT_DB_PATH = "~/.agent-platform/agent.db";

/** 默认配置文件位置：`~/.agent-platform/config.toml`。 */
export const DEFAULT_CONFIG_PATH = "~/.agent-platform/config.toml";

/** 展开 `~` 前缀到用户主目录。 */
function resolveHome(p: string): string {
  return p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

/**
 * 读取配置文件（`[model]` + `[mcp]` 段）。文件不存在返回空对象；
 * 存在但非法（TOML 语法错误）则抛错，避免静默忽略手误。
 */
export function readConfigFile(path: string = DEFAULT_CONFIG_PATH): PersistedConfig {
  const resolved = resolveHome(path);
  let raw: string;
  try {
    raw = readFileSync(resolved, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`读取配置文件失败: ${resolved}: ${(err as Error).message}`);
  }
  try {
    return parseToml(raw) as PersistedConfig;
  } catch (err) {
    throw new Error(`解析配置文件失败: ${resolved}: ${(err as Error).message}`);
  }
}

/**
 * 把 provider/model/baseUrl/apiKeyEnvName 与（可选的）[mcp.servers] 写入配置文件。
 * **绝不写入 apiKey**。目录不存在时自动创建。
 */
export function writeConfigFile(
  cfg: Pick<AppConfig, "provider" | "model" | "baseUrl" | "apiKeyEnvName">,
  path: string = DEFAULT_CONFIG_PATH,
  mcp?: PersistedMcp,
): void {
  const resolved = resolveHome(path);
  mkdirSync(dirname(resolved), { recursive: true });
  const model: PersistedModel = { provider: cfg.provider, model: cfg.model };
  if (cfg.baseUrl) model.base_url = cfg.baseUrl;
  if (cfg.apiKeyEnvName && cfg.apiKeyEnvName !== "AGENT_API_KEY") model.api_key_env = cfg.apiKeyEnvName;
  const doc: PersistedConfig = { model };
  if (mcp && Object.keys(mcp.servers ?? {}).length > 0) doc.mcp = mcp;
  writeFileSync(resolved, stringifyToml(doc), "utf8");
}

/**
 * 从环境变量装载配置（默认值见下），可选叠加持久化文件（文件字段覆盖默认值，环境变量仍最高）。
 * @param env 环境变量快照（默认 `process.env`，测试可传入自定义对象隔离）。
 * @param file 可选：`readConfigFile()` 的结果（取 `model` 段），合并优先级低于 env。
 * @returns 规范化后的 {AppConfig}。
 * @throws 当 `AGENT_PORT` 不是 0–65535 的整数时抛错。
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, file?: PersistedConfig): AppConfig {
  const port = Number(env.AGENT_PORT ?? 8765);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`AGENT_PORT 非法: ${env.AGENT_PORT}`);
  }
  const cfg: AppConfig = {
    provider: env.AGENT_MODEL_PROVIDER ?? file?.model?.provider ?? "mock",
    model: env.AGENT_MODEL_NAME ?? file?.model?.model ?? "mock-default",
    baseUrl: env.AGENT_BASE_URL ?? file?.model?.base_url,
    apiKeyEnvName: env.AGENT_API_KEY_ENV ?? file?.model?.api_key_env ?? "AGENT_API_KEY",
    host: env.AGENT_HOST ?? "127.0.0.1",
    port,
    dbPath: env.AGENT_DB_PATH ?? DEFAULT_DB_PATH,
  };
  return cfg;
}