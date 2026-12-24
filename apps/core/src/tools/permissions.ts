import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

// 工作区权限规则：`<工作区>/.agent/settings.local.json` 的 `permissions.allow[]`。
//
// 规则语法采用 Claude Code 风格：`ToolName`（整工具放行）或 `ToolName(spec)`；
// `spec` 以 `:*` 结尾表示前缀匹配（`Bash(git status:*)` 匹配 `git status`
// 以及以其为前缀的命令），否则为精确匹配。别名表兼容 Claude Code 习惯写法
// （`Bash(...)` → `shell_run`）。规则的唯一写入入口是审批的「始终允许」。

/** 工作区权限文件相对路径（`.agent/settings.local.json`）。 */
export const PERMISSIONS_FILE = join(".agent", "settings.local.json");

/** Claude Code 风格工具名 → 本平台工具名的别名表。 */
const TOOL_ALIASES: Record<string, string> = {
  Bash: "shell_run",
  Read: "file_read",
  Edit: "file_edit",
  Grep: "grep",
  Glob: "glob",
};

/** 规则解析：`ToolName` 或 `ToolName(spec)`。 */
const RULE_RE = /^([A-Za-z_][\w-]*)(?:\((.*)\))?$/;

/** 非 shell 工具在规则里匹配的主参数键（按顺序取第一个非空字符串）。 */
const PRIMARY_ARG_KEYS = ["path", "pattern", "filename", "dir", "url", "query", "message"];

export interface WorkspacePermissions {
  /** 允许规则原文列表（按文件顺序）。 */
  allow: string[];
  /** 文件存在但 JSON 非法；此时 allow 为空、审批照常进行。 */
  malformed?: boolean;
}

/** 规范化工具名（走别名表）。 */
function canonicalTool(name: string): string {
  return TOOL_ALIASES[name] ?? name;
}

/** 归一化命令文本：去首尾空白 + 连续空白折叠为单空格（不做 shell 解析）。 */
export function normalizeCommand(command: string): string {
  return command.trim().replace(/\s+/g, " ");
}

/**
 * 读取工作区的允许规则。
 *
 * 每次审批现读（不缓存），文件不存在或非法时返回空列表且不抛错。
 *
 * @param workspace 工作区目录；缺省时以进程 cwd 为边界。
 * @returns 允许规则列表与格式错误标记。
 */
export async function readWorkspacePermissions(
  workspace?: string,
): Promise<WorkspacePermissions> {
  const file = join(workspace ?? process.cwd(), PERMISSIONS_FILE);
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { allow: [] };
    throw err;
  }
  try {
    const doc = JSON.parse(raw) as { permissions?: { allow?: unknown } };
    const allow = Array.isArray(doc.permissions?.allow)
      ? doc.permissions.allow.filter((r): r is string => typeof r === "string")
      : [];
    return { allow };
  } catch {
    return { allow: [], malformed: true };
  }
}

/**
 * 把一条允许规则写入工作区权限文件（保留文件里的其他字段）。
 *
 * 文件不存在时创建 `.agent/` 目录与新文件；规则已存在时不重复添加。
 *
 * @param workspace 工作区目录。
 * @param rule 规则文本（如 `Bash(git status:*)`）。
 * @returns `added` 是否新增、`rules` 写入后的全部规则。
 */
export async function writeAllowRule(
  workspace: string,
  rule: string,
): Promise<{ added: boolean; rules: string[] }> {
  const file = join(workspace, PERMISSIONS_FILE);
  let doc: Record<string, unknown> = {};
  try {
    const raw = await readFile(file, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      doc = parsed as Record<string, unknown>;
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // 文件不存在或 JSON 非法时都从空文档重新开始（坏文件不阻断写入）。
    if (code !== "ENOENT" && code !== "ENOTDIR" && !(err instanceof SyntaxError)) throw err;
  }
  const perm = (doc.permissions && typeof doc.permissions === "object"
    ? doc.permissions
    : {}) as Record<string, unknown>;
  const rules = Array.isArray(perm.allow)
    ? perm.allow.filter((r): r is string => typeof r === "string")
    : [];
  const added = !rules.includes(rule);
  if (added) rules.push(rule);
  doc.permissions = { ...perm, allow: rules };
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
  return { added, rules };
}

/**
 * 判断一条规则是否命中一次工具调用。
 *
 * @param rule 规则原文（如 `Bash(git status:*)`）。
 * @param toolName 调用工具名（如 `shell_run`）。
 * @param args 调用参数（shell 取 `command`，其余工具取主参数）。
 * @returns 是否命中。
 */
export function matchPermissionRule(
  rule: string,
  toolName: string,
  args: Record<string, unknown>,
): boolean {
  const parsed = parseRule(rule);
  if (!parsed) return false;
  if (canonicalTool(parsed.tool) !== toolName) return false;
  if (parsed.spec === undefined) return true;

  const target = targetOf(toolName, args);
  if (target === undefined) return false;
  if (parsed.spec.endsWith(":*")) {
    const prefix = parsed.spec.slice(0, -2).trim();
    return target === prefix || target.startsWith(`${prefix} `);
  }
  return target === parsed.spec.trim();
}

/**
 * 生成「始终允许」要写入的规则。
 *
 * shell 命令取归一化后前两个 token 作为前缀（不足则全部），如
 * `git status -s` → `Bash(git status:*)`；其他工具写整工具规则。
 *
 * @param toolName 工具名。
 * @param args 调用参数。
 * @returns 规则文本；无法生成时返回 undefined。
 */
export function deriveRule(toolName: string, args: Record<string, unknown>): string | undefined {
  if (toolName === "shell_run") {
    const command = typeof args.command === "string" ? normalizeCommand(args.command) : "";
    if (!command) return undefined;
    const prefix = command.split(" ").slice(0, 2).join(" ");
    return `Bash(${prefix}:*)`;
  }
  return toolName;
}

function parseRule(rule: string): { tool: string; spec?: string } | undefined {
  const m = RULE_RE.exec(rule.trim());
  if (!m) return undefined;
  return { tool: m[1]!, spec: m[2] };
}

function targetOf(toolName: string, args: Record<string, unknown>): string | undefined {
  if (toolName === "shell_run") {
    return typeof args.command === "string" ? normalizeCommand(args.command) : undefined;
  }
  for (const key of PRIMARY_ARG_KEYS) {
    const v = args[key];
    if (typeof v === "string" && v.trim()) return normalizeCommand(v);
  }
  return undefined;
}
