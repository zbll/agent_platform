import type { McpServerInfo, ProviderConfig, ProviderProfile } from "@agent-platform/shared";

/** 可选 provider（不含 mock，模型配置只面向真实 provider）。 */
export const PROVIDERS: { value: string; label: string; hint: string }[] = [
  { value: "openai-compatible", label: "OpenAI 兼容（DeepSeek/豆包/通义…）", hint: "需 key + baseURL" },
  { value: "anthropic", label: "Anthropic（Claude）", hint: "需 key" },
  { value: "ollama", label: "Ollama（本地）", hint: "无需 key" },
];

/** 表单控件通用样式（select 与 input 对齐）。 */
export const field =
  "h-8 rounded-md border border-input bg-background px-2.5 text-sm outline-none focus:border-ring focus:ring-2 focus:ring-ring/50";

/** provider 配置档的编辑形态（字段全字符串便于 Input 绑定）。 */
export interface ProfileRow {
  name: string;
  provider: string;
  model: string;
  baseUrl: string;
  /** 是否已保存 key（界面提示用，不回传 key 值）。 */
  hasKey?: boolean;
}

/** MCP 传输类型。 */
export type McpTransport = "stdio" | "http" | "sse";

/** MCP 服务的编辑/展示形态。 */
export interface McpRow {
  key: string;
  name: string;
  type: McpTransport;
  command: string;
  args: string;
  url: string;
  /** 每行 `Key: Value`，便于编辑。 */
  headers: string;
  enabled: boolean;
  status?: "connected" | "error" | "disabled";
  /** 配置来源：项目级 `.mcp.json` 或用户配置。 */
  source?: "config" | "project";
  tools: number;
  error?: string;
}

/** MCP 编辑弹窗的草稿。 */
export interface McpDraft {
  name: string;
  type: McpTransport;
  command: string;
  args: string;
  url: string;
  headers: string;
  enabled: boolean;
}

/** 模型配置编辑弹窗的打开态。 */
export interface ProfileEditState {
  index: number;
  draft: ProfileRow;
  apiKey: string;
}

/** MCP 编辑弹窗的打开态。 */
export interface McpEditState {
  key: string;
  isNew: boolean;
  draft: McpDraft;
}

/** 技能编辑弹窗的打开态（草稿）。 */
export interface SkillEditState {
  /** 编辑目标名（新建时为空，由输入框填写）。 */
  name: string;
  /** 是否新建（决定弹窗标题与是否可删除）。 */
  isNew: boolean;
  /** SKILL.md 正文草稿。 */
  content: string;
  /** 是否内置技能（只读查看，不可保存/删除）。 */
  builtin?: boolean;
}

/**
 * 编辑行 → 协议里的 ProviderProfile（不含 key）。
 *
 * @param rows 设置页编辑行。
 * @returns 用于 `config.saveProfiles` 的配置档列表。
 */
export const toProfiles = (rows: ProfileRow[]): ProviderProfile[] =>
  rows.map((p) => ({
    name: p.name.trim(),
    provider: p.provider,
    model: p.model.trim(),
    baseUrl: p.baseUrl.trim() || undefined,
  }));

/**
 * ProviderConfig.profiles → 编辑行（带 hasKey 供界面提示）。
 *
 * @param c 服务端返回的配置信息。
 * @returns 设置页列表行。
 */
export const rowsFromConfig = (c: ProviderConfig): ProfileRow[] =>
  (c.profiles ?? []).map((p) => ({
    name: p.name,
    provider: p.provider,
    model: p.model,
    baseUrl: p.baseUrl ?? "",
    hasKey: Boolean(p.hasKey),
  }));

/**
 * McpServerInfo → 编辑/展示行。
 *
 * @param s 服务端返回的 MCP 服务状态。
 * @returns 设置页 MCP 行。
 */
export const mcpRowFromInfo = (s: McpServerInfo): McpRow => {
  const cfg = s.config;
  return {
    key: s.name,
    name: s.name,
    type: cfg?.type ?? (cfg?.url ? "http" : "stdio"),
    command: cfg?.command ?? "",
    args: (cfg?.args ?? []).join(" "),
    url: cfg?.url ?? "",
    headers: headersToText(cfg?.headers),
    enabled: cfg?.enabled !== false,
    status: s.status,
    source: s.source,
    tools: s.tools,
    error: s.error,
  };
};

/**
 * 请求头映射 → 多行文本。
 *
 * @param headers 请求头。
 * @returns 每行 `Key: Value`；空映射返回空串。
 */
export function headersToText(headers?: Record<string, string>): string {
  return Object.entries(headers ?? {})
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n");
}

/**
 * 多行文本 → 请求头映射。
 *
 * @param text 每行 `Key: Value`。
 * @returns 请求头；空文本返回 undefined。
 * @throws 行内缺少冒号或键为空时抛错。
 */
export function textToHeaders(text: string): Record<string, string> | undefined {
  const headers: Record<string, string> = {};
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) throw new Error(`请求头第 ${index + 1} 行格式应为 Key: Value`);
    headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}
