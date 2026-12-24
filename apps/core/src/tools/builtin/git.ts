import { z } from "zod";
import { registerTool, type ToolContext } from "../registry";
import { resolveInWorkspace } from "../sandbox";

// 内置 git 封装工具：git_status / git_diff / git_log / git_commit / git_branch。
//
// 设计（用户确认：git 用封装工具，不经裸 shell）：统一 `Bun.spawn(["git", ...])`
// 于工作区根目录执行，参数以数组传递（不经 shell，无注入面）；不做 git_push。
// 读操作 low 风险；git_commit / git_branch 的写动作 high 风险（走审批）。

const MAX_OUTPUT_CHARS = 20_000;

interface GitResult {
  ok: boolean;
  text: string;
}

/** 执行 git 子命令并返回文本结果（非仓库/git 不存在时给中文错误提示）。 */
async function runGit(
  ctx: ToolContext,
  args: string[],
  opts?: { maxChars?: number },
): Promise<GitResult> {
  const cwd = resolveInWorkspace(ctx.workspace, ".");
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const maxChars = opts?.maxChars ?? MAX_OUTPUT_CHARS;
  let text = `${stdout}${stderr}`.trim();
  if (text.length > maxChars) text = `${text.slice(0, maxChars)}\n…（输出已截断）`;
  if (code !== 0) {
    if (/not a git repository/i.test(text)) return { ok: false, text: "当前工作区不是 git 仓库" };
    if (/not found|ENOENT/i.test(text)) return { ok: false, text: "未找到 git 命令（请确认已安装 git）" };
  }
  return { ok: code === 0, text };
}

/** 校验分支名：交给 git check-ref-format 判定。 */
async function validBranchName(ctx: ToolContext, name: string): Promise<boolean> {
  const r = await runGit(ctx, ["check-ref-format", "--branch", name]);
  return r.ok;
}

registerTool({
  name: "git_status",
  description: "查看工作区 git 仓库的当前状态（分支与变更文件列表）。只读。",
  schema: z.object({}),
  risk: "low",
  run: async (_raw, ctx) => {
    const r = await runGit(ctx, ["status", "--porcelain=v1", "--branch"]);
    if (!r.ok) throw new Error(r.text);
    return r.text || "（工作区干净）";
  },
});

registerTool({
  name: "git_diff",
  description: "查看工作区的 git 差异（未暂存或 staged）。只读。",
  schema: z.object({
    staged: z.boolean().optional(),
    path: z.string().optional(),
    context_lines: z.number().int().min(0).max(20).default(3),
  }),
  risk: "low",
  run: async (rawArgs, ctx) => {
    const { staged, path, context_lines } = z
      .object({
        staged: z.boolean().optional(),
        path: z.string().optional(),
        context_lines: z.number().int().min(0).max(20).default(3),
      })
      .parse(rawArgs);
    const args = ["diff", `-U${context_lines}`];
    if (staged) args.push("--staged");
    if (path) args.push("--", path);
    const r = await runGit(ctx, args);
    if (!r.ok) throw new Error(r.text);
    return r.text || "（无差异）";
  },
});

registerTool({
  name: "git_log",
  description: "查看工作区 git 仓库的近期提交记录（oneline）。只读。",
  schema: z.object({
    limit: z.number().int().min(1).max(100).default(10),
    path: z.string().optional(),
  }),
  risk: "low",
  run: async (rawArgs, ctx) => {
    const { limit, path } = z
      .object({ limit: z.number().int().min(1).max(100).default(10), path: z.string().optional() })
      .parse(rawArgs);
    const args = ["log", "--oneline", "-n", String(limit)];
    if (path) args.push("--", path);
    const r = await runGit(ctx, args);
    if (!r.ok) throw new Error(r.text);
    return r.text || "（暂无提交）";
  },
});

registerTool({
  name: "git_commit",
  description:
    "提交工作区 git 改动：先 `git add` 指定文件（不传 files 则只提交已暂存的改动，不自动 add -A），再 `git commit -m`。返回提交 hash。",
  schema: z.object({
    message: z.string().min(1),
    files: z.array(z.string().min(1)).optional(),
  }),
  risk: "high",
  run: async (rawArgs, ctx) => {
    const { message, files } = z
      .object({ message: z.string().min(1), files: z.array(z.string().min(1)).optional() })
      .parse(rawArgs);
    if (files?.length) {
      const add = await runGit(ctx, ["add", "--", ...files]);
      if (!add.ok) throw new Error(`git add 失败: ${add.text}`);
    }
    const commit = await runGit(ctx, ["commit", "-m", message]);
    if (!commit.ok) throw new Error(`git commit 失败: ${commit.text}`);
    const hash = await runGit(ctx, ["rev-parse", "--short", "HEAD"]);
    return `已提交 ${hash.ok ? hash.text.trim() : ""}\n${commit.text}`;
  },
});

registerTool({
  name: "git_branch",
  description:
    "查看或切换/创建 git 分支：action=list 列出分支（只读）；create 创建并切换；switch 切换已有分支。",
  schema: z.object({
    action: z.enum(["list", "create", "switch"]),
    name: z.string().min(1).optional(),
  }),
  risk: "high",
  run: async (rawArgs, ctx) => {
    const { action, name } = z
      .object({ action: z.enum(["list", "create", "switch"]), name: z.string().min(1).optional() })
      .parse(rawArgs);
    if (action === "list") {
      const r = await runGit(ctx, ["branch", "-a"]);
      if (!r.ok) throw new Error(r.text);
      return r.text || "（暂无分支）";
    }
    if (!name) throw new Error(`${action} 需要提供分支名 name`);
    if (!(await validBranchName(ctx, name))) throw new Error(`非法分支名: ${name}`);
    const r = await runGit(ctx, action === "create" ? ["switch", "-c", name] : ["switch", name]);
    if (!r.ok) throw new Error(`git switch 失败: ${r.text}`);
    return r.text || `已切换到分支 ${name}`;
  },
});
