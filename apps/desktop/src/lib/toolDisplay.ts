// 工具调用在界面上的可读化：中文名、参数摘要、状态与 JSON 格式化。

export type ToolStatus = "running" | "success" | "failed" | "denied" | "answered" | "pending";

const TOOL_LABELS: Record<string, string> = {
  web_fetch: "抓取网页",
  write_memo: "写入文件",
  file_list: "列出文件",
  file_read: "读取文件",
  doc_read: "读取文档",
  ask_user: "请求澄清",
  shell_run: "执行命令",
  file_edit: "编辑文件",
  grep: "搜索内容",
  glob: "查找文件",
  git_status: "Git 状态",
  git_diff: "Git 差异",
  git_log: "Git 日志",
  git_commit: "Git 提交",
  git_branch: "Git 分支",
};

/**
 * 工具名 → 界面展示名。
 *
 * @param name 工具名。
 * @returns 中文展示名；未知工具原样返回。
 */
export function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? name;
}

export const STATUS_TEXT: Record<ToolStatus, string> = {
  running: "运行中",
  success: "完成",
  failed: "失败",
  denied: "已拒绝",
  answered: "已回答",
  pending: "无结果",
};

/**
 * 从工具结果文本判断状态。
 *
 * @param name 工具名（`ask_user` 视为已回答）。
 * @param content 工具结果文本（失败以「执行失败/工具不存在」开头）。
 * @returns 工具状态。
 */
export function statusFromResult(name: string, content: string): ToolStatus {
  if (name === "ask_user") return "answered";
  if (/^(执行失败|工具不存在)/.test(content)) return "failed";
  if (/用户拒绝了工具/.test(content)) return "denied";
  return "success";
}

/**
 * 合并多个工具的状态：失败优先，其次运行中/拒绝/无结果。
 *
 * @param statuses 单个工具的状态列表。
 * @returns 聚合后的状态。
 */
export function aggregateToolStatus(statuses: ToolStatus[]): ToolStatus {
  if (statuses.includes("failed")) return "failed";
  if (statuses.includes("running")) return "running";
  if (statuses.includes("denied")) return "denied";
  if (statuses.includes("pending")) return "pending";
  if (statuses.length > 0 && statuses.every((s) => s === "answered")) return "answered";
  return "success";
}

const SUMMARY_KEYS = ["question", "command", "path", "filename", "dir", "url", "query", "content"];

/**
 * 把参数 JSON 压成一句可读摘要（优先取路径/文件名/URL/问题等关键字段）。
 *
 * @param rawArgs 参数 JSON 字符串（可能被截断）。
 * @returns 用于卡片单行展示的摘要。
 */
export function summarizeArgs(rawArgs: string): string {
  const args = parseObject(rawArgs);
  if (!args) {
    const text = rawArgs.trim();
    return text ? truncate(text, 100) : "无参数";
  }
  for (const key of SUMMARY_KEYS) {
    const v = args[key];
    if (typeof v === "string" && v.trim()) return truncate(v.trim(), 100);
  }
  const flat = Object.entries(args).filter(([, v]) =>
    ["string", "number", "boolean"].includes(typeof v),
  );
  if (flat.length > 0) {
    return flat
      .slice(0, 2)
      .map(([k, v]) => `${k}=${truncate(String(v), 40)}`)
      .join(" · ");
  }
  const keys = Object.keys(args);
  return keys.length > 0 ? `${keys.slice(0, 3).join(", ")}${keys.length > 3 ? " …" : ""}` : "无参数";
}

/**
 * 输出尽量按 JSON 美化；非 JSON（纯文本/错误）原样显示。
 *
 * @param text 工具输出文本。
 * @returns 适合放在 `<pre>` 中展示的文本。
 */
export function formatJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/**
 * 规则型工具（审批时使用「拒绝 / 本次运行 / 始终允许」三选项）。
 *
 * 判定与 core 生成规则的口径一致：带 command 的 shell 调用、带 diff 预览的
 * 文件编辑、以及显式列出的 git 写操作。
 */
export function isRuleTool(name: string): boolean {
  return name === "shell_run" || name === "file_edit" || name === "git_commit" || name === "git_branch";
}

/**
 * 前端镜像 core 的 `deriveRule`：预测「始终允许」将写入的权限规则。
 *
 * @param name 工具名。
 * @param args 调用参数。
 * @returns 规则文本（如 `Bash(git status:*)`）；无法生成时返回工具名。
 */
export function rulePreview(name: string, args: Record<string, unknown>): string {
  if (name === "shell_run") {
    const command = typeof args.command === "string" ? args.command.trim().replace(/\s+/g, " ") : "";
    if (!command) return "shell_run";
    const prefix = command.split(" ").slice(0, 2).join(" ");
    return `Bash(${prefix}:*)`;
  }
  return name;
}

export type DiffLineKind = "add" | "del" | "hunk" | "meta" | "ctx";

/**
 * 按 unified diff 行前缀分类（用于着色）。
 *
 * @param line diff 的某一行。
 * @returns 行类型：新增/删除/hunk 头/文件头/上下文。
 */
export function classifyDiffLine(line: string): DiffLineKind {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("--- ") || line.startsWith("+++ ")) return "meta";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "ctx";
}
