// 运行时配置：环境变量为准，另支持 `~/.agent-platform/config.toml` 持久化。
//
// 读取顺序（前高后低）：环境变量显式设置（provider/model/base_url）> 配置文件
// `[model]` 段 > 内置默认值。
//
// API Key 的处理：加密落盘。多套配置档存在 `[providers.<name>]`，key 以
// `api_key_enc`（AES-GCM 密文）保存；运行时解密到内存（见 security/crypto.ts）。
// 不再从环境变量读取 key。

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { encryptSecret } from "./security/crypto";

/** 运行期配置快照（一次 loadConfig/apply 的产物）。 */
export interface AppConfig {
  /** 模型 provider 名：mock / openai-compatible / anthropic / ollama。 */
  provider: string;
  /** 模型名（如 `deepseek-chat`、`mock-default`）。 */
  model: string;
  /** OpenAI 兼容端点等 baseURL。 */
  baseUrl?: string;
  /** 解密后的 API key（运行时内存；未配置则 undefined；明文永不落盘）。 */
  apiKey?: string;
  /** WS 服务监听地址。 */
  host: string;
  /** WS 服务监听端口，0–65535。 */
  port: number;
  /** 核心数据库路径。 */
  dbPath: string;
  /**
   * WS 握手 token（由桌面壳经环境变量注入）。未设置时不校验——仅限本机开发，
   * 打包后的 sidecar 由壳生成随机 token 并注入同一份给 WebView。
   */
  wsToken?: string;
}

/** 持久化的 `[model]` 段（当前生效档 + active 指针）。 */
export interface PersistedModel {
  provider?: string;
  model?: string;
  base_url?: string;
  /** 当前激活的配置档名。 */
  active?: string;
  /**
   * @deprecated 旧版“key 环境变量名”字段；仅用于迁移。
   * 若其值形如密钥（非全大写变量名），迁移时会加密成 api_key_enc。
   */
  api_key_env?: string;
}

/** `[providers.<name>]` 段：单个配置档。 */
export interface PersistedProfile {
  provider?: string;
  model?: string;
  base_url?: string;
  /** 加密后的 API key（密文；明文永不落盘）。 */
  api_key_enc?: string;
}

/** 单个 MCP server 配置（`[mcp.servers.<name>]` 或项目级 `.mcp.json`）。 */
export interface PersistedMcpServer {
  /** 传输类型；缺省时按 `url` 推断 http，否则 stdio。 */
  type?: "stdio" | "http" | "sse";
  /** stdio：启动命令（如 `bun`）。 */
  command?: string;
  /** stdio：命令参数。 */
  args?: string[];
  /** stdio：子进程环境变量。 */
  env?: Record<string, string>;
  /** http/sse：服务端 URL。 */
  url?: string;
  /** http/sse：请求头（如 Authorization）。 */
  headers?: Record<string, string>;
  /** 是否启用；停用的不连接。 */
  enabled?: boolean;
}

/** `[mcp]` 段：servers 是一个 name → 配置 的映射。 */
export interface PersistedMcp {
  servers?: Record<string, PersistedMcpServer>;
}

/** `[search]` 段：联网搜索配置（Tavily key 以密文保存）。 */
export interface PersistedSearch {
  /** 搜索源：`bing`（Bing RSS，无需 key）/ `tavily`。 */
  provider?: string;
  /** 加密后的 Tavily key（api_key_enc）。 */
  api_key_enc?: string;
}

/** 配置文件顶层结构：`[model]` + `[providers]` + `[mcp]` + `[search]` 段。 */
export interface PersistedConfig {
  model?: PersistedModel;
  providers?: Record<string, PersistedProfile>;
  mcp?: PersistedMcp;
  search?: PersistedSearch;
}

/** 运行时可用的配置档（含 encKey 密文，供 runtime 解密）。 */
export interface StoredProfile {
  name: string;
  provider: string;
  model: string;
  baseUrl?: string;
  /** 加密后的 key（api_key_enc），无 key 时 undefined。 */
  encKey?: string;
}

/** 默认数据库位置：`~/.agent-platform/agent.db`。 */
export const DEFAULT_DB_PATH = "~/.agent-platform/agent.db";

/** 默认配置文件位置：`~/.agent-platform/config.toml`。 */
export const DEFAULT_CONFIG_PATH = "~/.agent-platform/config.toml";

// 展开 `~` 前缀到用户主目录。
function resolveHome(p: string): string {
  return p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

/**
 * 读取配置文件（`[model]` + `[providers]` + `[mcp]` + `[search]` 段）。
 *
 * @param path 配置文件路径，支持 `~` 前缀。
 * @returns 解析后的配置；文件不存在时返回空对象。
 * @throws 文件存在但无法读取或 TOML 解析失败时抛错。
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
 * 展开字符串里的 `${VAR}`（项目级 `.mcp.json` 常用它引用环境变量）。
 * 未定义的变量保持原样，避免把 token 静默替换成空串。
 *
 * @param value 原始字符串。
 * @param env 环境变量来源。
 * @returns 展开后的字符串。
 */
function expandEnv(value: string, env: NodeJS.ProcessEnv): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name: string) => {
    const replacement = env[name];
    return replacement === undefined ? match : replacement;
  });
}

/**
 * 解析 `.mcp.json` 文本（Claude Code 风格 `mcpServers` 映射）。
 *
 * 支持 `stdio` / `http` / `sse`，缺省 `type` 时按 `url` 推断 http，否则按 command 推断 stdio。
 *
 * @param text 文件内容。
 * @param env 环境变量来源（用于 `${VAR}` 展开）。
 * @returns 服务名 → 配置。
 * @throws JSON 非法、`mcpServers` 缺失或单个服务配置不完整时抛错。
 */
export function parseMcpJson(
  text: string,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, PersistedMcpServer> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`JSON 解析失败: ${(err as Error).message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("顶层必须是对象");
  }
  const servers = (parsed as { mcpServers?: unknown }).mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
    throw new Error("缺少 mcpServers 对象");
  }

  const result: Record<string, PersistedMcpServer> = {};
  for (const [name, raw] of Object.entries(servers as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`服务 ${name} 的配置必须是对象`);
    }
    const obj = raw as Record<string, unknown>;
    const rawType = obj.type;
    const url = typeof obj.url === "string" ? expandEnv(obj.url, env).trim() : undefined;
    const command =
      typeof obj.command === "string" ? expandEnv(obj.command, env).trim() : undefined;

    let type: PersistedMcpServer["type"];
    if (rawType === undefined) {
      type = url ? "http" : command ? "stdio" : undefined;
    } else if (rawType === "http" || rawType === "sse" || rawType === "stdio") {
      type = rawType;
    } else if (rawType === "streamable-http" || rawType === "streamableHttp") {
      type = "http";
    } else {
      throw new Error(`服务 ${name} 的 type 不支持: ${String(rawType)}`);
    }

    const cfg: PersistedMcpServer = { type };
    if (type === "stdio") {
      if (!command) throw new Error(`服务 ${name} 缺少 command`);
      cfg.command = command;
      if (obj.args !== undefined) {
        if (!Array.isArray(obj.args) || obj.args.some((a) => typeof a !== "string")) {
          throw new Error(`服务 ${name} 的 args 必须是字符串数组`);
        }
        cfg.args = (obj.args as string[]).map((a) => expandEnv(a, env));
      }
      if (obj.env !== undefined) cfg.env = stringRecord(name, "env", obj.env, env);
    } else if (type === "http" || type === "sse") {
      if (!url) throw new Error(`服务 ${name} 缺少 url`);
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(url);
      } catch {
        throw new Error(`服务 ${name} 的 url 非法: ${url}`);
      }
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        throw new Error(`服务 ${name} 的 url 仅支持 http/https: ${url}`);
      }
      cfg.url = url;
      if (obj.headers !== undefined) cfg.headers = stringRecord(name, "headers", obj.headers, env);
    } else {
      throw new Error(`服务 ${name} 缺少 command 或 url`);
    }
    if (obj.enabled !== undefined) {
      if (typeof obj.enabled !== "boolean") throw new Error(`服务 ${name} 的 enabled 必须是布尔值`);
      cfg.enabled = obj.enabled;
    }
    result[name] = cfg;
  }
  return result;
}

/** 校验并展开字符串映射（env/headers）。 */
function stringRecord(
  server: string,
  field: string,
  value: unknown,
  env: NodeJS.ProcessEnv,
): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`服务 ${server} 的 ${field} 必须是对象`);
  }
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw !== "string") throw new Error(`服务 ${server} 的 ${field}.${key} 必须是字符串`);
    out[key] = expandEnv(raw, env);
  }
  return out;
}

/**
 * 读取项目级 `.mcp.json`；文件不存在时返回空对象。
 *
 * @param path 文件路径，支持 `~` 前缀。
 * @param env 环境变量来源。
 * @returns 服务名 → 配置。
 * @throws 文件读取或解析失败时抛错。
 */
export function readMcpJsonFile(
  path: string,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, PersistedMcpServer> {
  const resolved = resolveHome(path);
  let raw: string;
  try {
    raw = readFileSync(resolved, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`读取 MCP 配置失败: ${resolved}: ${(err as Error).message}`);
  }
  try {
    return parseMcpJson(raw, env);
  } catch (err) {
    throw new Error(`解析 MCP 配置失败: ${resolved}: ${(err as Error).message}`);
  }
}

/**
 * 合并项目级 `.mcp.json` 与 `config.toml` 的 MCP 配置；同名时以用户配置为准。
 *
 * @param project `.mcp.json` 里的服务。
 * @param config `config.toml` 里的服务。
 * @returns 合并后的服务表（不修改入参）。
 */
export function mergeMcpServers(
  project: Record<string, PersistedMcpServer> = {},
  config: Record<string, PersistedMcpServer> = {},
): Record<string, PersistedMcpServer> {
  return { ...project, ...config };
}

/**
 * 从配置文件解析全部配置档（含密文）。
 *
 * 无 `[providers]` 时把旧的 `[model]` 迁成名为 `default` 的单一档。
 *
 * @param file `readConfigFile` 的结果。
 * @returns 配置档列表与当前激活档名（`active`）。
 */
export function readProfiles(file: PersistedConfig): {
  profiles: StoredProfile[];
  active?: string;
} {
  const list: StoredProfile[] = [];
  for (const [name, p] of Object.entries(file.providers ?? {})) {
    // 新配置档可能尚未选择模型（model 为空串），只要求 provider 存在即可加载。
    if (!p.provider) continue;
    list.push({
      name,
      provider: p.provider,
      model: p.model ?? "",
      baseUrl: p.base_url,
      encKey: p.api_key_enc,
    });
  }
  if (list.length === 0 && file.model?.provider) {
    // 旧配置迁移：把 [model] 变成 default 档。若旧 api_key_env 的值其实是密钥
    // （不是全大写环境变量名），加密迁移为 encKey，避免密钥丢失或明文残留。
    const legacy = file.model.api_key_env;
    const encKey = legacy && !/^[A-Z][A-Z0-9_]*$/.test(legacy) ? encryptSecret(legacy) : undefined;
    list.push({
      name: "default",
      provider: file.model.provider,
      model: file.model.model ?? "",
      baseUrl: file.model.base_url,
      encKey,
    });
  }
  return { profiles: list, active: file.model?.active };
}

/**
 * 把当前激活的 provider/model、配置档列表（含密文）、`[mcp.servers]` 与 `[search]` 写入配置文件。
 *
 * 明文 key 不在此层出现（调用方已加密为 encKey/api_key_enc）。
 *
 * @param cfg 当前生效的 provider/model/baseUrl。
 * @param path 目标配置文件路径（支持 `~`）。
 * @param mcp MCP 配置；无 server 时不写该段。
 * @param profiles 配置档列表（含密文）。
 * @param active 当前激活档名。
 * @param search 搜索配置；未配置 provider/key 时不写该段。
 */
export function writeConfigFile(
  cfg: Pick<AppConfig, "provider" | "model" | "baseUrl">,
  path: string = DEFAULT_CONFIG_PATH,
  mcp?: PersistedMcp,
  profiles?: StoredProfile[],
  active?: string,
  search?: PersistedSearch,
): void {
  const resolved = resolveHome(path);
  mkdirSync(dirname(resolved), { recursive: true });
  const model: PersistedModel = { provider: cfg.provider, model: cfg.model };
  if (cfg.baseUrl) model.base_url = cfg.baseUrl;
  if (active) model.active = active;
  const doc: PersistedConfig = { model };
  if (profiles && profiles.length > 0) {
    doc.providers = {};
    for (const p of profiles) {
      const pp: PersistedProfile = { provider: p.provider, model: p.model };
      if (p.baseUrl) pp.base_url = p.baseUrl;
      if (p.encKey) pp.api_key_enc = p.encKey;
      doc.providers[p.name] = pp;
    }
  }
  if (mcp && Object.keys(mcp.servers ?? {}).length > 0) doc.mcp = mcp;
  if (search && (search.provider || search.api_key_enc)) doc.search = search;
  writeFileSync(resolved, stringifyToml(doc), "utf8");
}

/**
 * 从环境变量装载配置，可选叠加持久化文件。
 *
 * 优先级：环境变量 > 配置文件字段 > 默认值。这里不处理 apiKey，
 * key 由 runtime 解密配置档后注入。
 *
 * @param env 环境变量来源，默认 `process.env`。
 * @param file 已解析的配置文件（可选）。
 * @returns 运行期配置快照。
 * @throws `AGENT_PORT` 不是 0–65535 的整数时抛错。
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, file?: PersistedConfig): AppConfig {
  const port = Number(env.AGENT_PORT ?? 8765);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`AGENT_PORT 非法: ${env.AGENT_PORT}`);
  }
  return {
    provider: env.AGENT_MODEL_PROVIDER ?? file?.model?.provider ?? "mock",
    model: env.AGENT_MODEL_NAME ?? file?.model?.model ?? "mock-default",
    baseUrl: env.AGENT_BASE_URL ?? file?.model?.base_url,
    host: env.AGENT_HOST ?? "127.0.0.1",
    port,
    dbPath: env.AGENT_DB_PATH ?? DEFAULT_DB_PATH,
    wsToken: env.AGENT_WS_TOKEN?.trim() || undefined,
  };
}
