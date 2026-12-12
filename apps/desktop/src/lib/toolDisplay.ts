/** 工具调用在界面上的可读化：中文名、参数摘要、状态与 JSON 格式化。 */

export type ToolStatus = "running" | "success" | "failed" | "denied" | "answered" | "pending";

const TOOL_LABELS: Record<string, string> = {
  web_fetch: "抓取网页",
  write_memo: "写入文件",
  file_list: "列出文件",
  file_read: "读取文件",
  doc_read: "读取文档",
  ask_user: "请求澄清",
};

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

/** 从工具结果文本判断状态（core 的失败文本以「执行失败/工具不存在」开头）。 */
export function statusFromResult(name: string, content: string): ToolStatus {
  if (name === "ask_user") return "answered";
  if (/^(执行失败|工具不存在)/.test(content)) return "failed";
  if (/用户拒绝了工具/.test(content)) return "denied";
  return "success";
}

/** 合并多个工具的状态：失败优先，其次运行中/拒绝/无结果。 */
export function aggregateToolStatus(statuses: ToolStatus[]): ToolStatus {
  if (statuses.includes("failed")) return "failed";
  if (statuses.includes("running")) return "running";
  if (statuses.includes("denied")) return "denied";
  if (statuses.includes("pending")) return "pending";
  if (statuses.length > 0 && statuses.every((s) => s === "answered")) return "answered";
  return "success";
}

const SUMMARY_KEYS = ["question", "path", "filename", "dir", "url", "query", "content"];

/** 把参数 JSON 压成一句可读摘要（优先取路径/文件名/URL/问题等关键字段）。 */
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

/** 输出尽量按 JSON 美化；非 JSON（纯文本/错误）原样显示。 */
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
