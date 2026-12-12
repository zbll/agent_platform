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

/** MCP 服务的编辑/展示形态。 */
export interface McpRow {
  key: string;
  name: string;
  command: string;
  args: string;
  enabled: boolean;
  status?: "connected" | "error" | "disabled";
  tools: number;
  error?: string;
}

/** MCP 编辑弹窗的草稿。 */
export interface McpDraft {
  name: string;
  command: string;
  args: string;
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
export const mcpRowFromInfo = (s: McpServerInfo): McpRow => ({
  key: s.name,
  name: s.name,
  command: s.config?.command ?? "",
  args: (s.config?.args ?? []).join(" "),
  enabled: s.config?.enabled !== false,
  status: s.status,
  tools: s.tools,
  error: s.error,
});
