import { z } from "zod";
import { registerTool } from "../registry";
import { resolveInWorkspace } from "../sandbox";

// 内置工具 `shell_run`：在工作区内以 shell 执行命令。
//
// 安全模型（设计确认：靠审批 + 沙箱约束，不做命令白名单）：
// - high 风险 → 审批节点必挂起；命中工作区 `.agent/settings.local.json`
//   的 `permissions.allow` 规则（如 `Bash(git status:*)`）时自动放行；
// - cwd 经 `resolveInWorkspace` 限定在工作区内；子进程 env 剔除疑似密钥变量；
// - 超时（默认 60s，上限 120s）杀进程；stdout/stderr 各截断 32KB；
// - 命令以当前用户权限运行，无法阻止其访问工作区外文件——这是已知边界，
//   由用户审批决定是否放行。
// - 退出码非 0 或超时时，结果文本以「执行失败」开头（复用 runTool/前端的 ok 判定）。

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_CHARS = 32_000;

const SECRET_ENV_RE = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i;

const ShellRunSchema = z.object({
  command: z.string().min(1),
  cwd: z.string().optional(),
  timeoutMs: z.number().int().min(1000).max(MAX_TIMEOUT_MS).default(DEFAULT_TIMEOUT_MS),
});

/** 构造子进程环境：剔除疑似密钥变量，禁用 git 交互式凭据提示。 */
function sanitizedEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (SECRET_ENV_RE.test(k)) continue;
    env[k] = v;
  }
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

function truncate(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  return { text: text.slice(0, max), truncated: true };
}

registerTool({
  name: "shell_run",
  description:
    "在工作区内通过系统 shell 执行命令（默认超时 60s，输出最多 32KB）。返回退出码、stdout 与 stderr；非 0 退出码时以「执行失败」开头。",
  schema: ShellRunSchema,
  risk: "high",
  run: async (rawArgs, ctx) => {
    const { command, cwd, timeoutMs } = ShellRunSchema.parse(rawArgs);
    const targetCwd = resolveInWorkspace(ctx.workspace, cwd ?? ".");
    const shellArgs = process.platform === "win32" ? ["cmd", "/c", command] : ["/bin/sh", "-c", command];
    // POSIX 下 detached 让 shell 成为新进程组组长（setsid），超时可对整个进程组
    // 发信号，避免 shell 被杀后其子进程仍持有 stdout/stderr 管道导致读取卡住。
    const detached = process.platform !== "win32";
    const proc = Bun.spawn(shellArgs, {
      cwd: targetCwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: sanitizedEnv(),
      detached,
    });

    const killTree = (signal: NodeJS.Signals) => {
      if (detached) {
        try {
          process.kill(-proc.pid, signal);
          return;
        } catch {
          // 进程组已不存在时退回单进程 kill
        }
      }
      proc.kill(signal);
    };

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree("SIGTERM");
      setTimeout(() => killTree("SIGKILL"), 1000);
    }, timeoutMs);

    // 防止管道写满阻塞：并行读空 stdout/stderr。
    const [stdoutRaw, stderrRaw, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]).finally(() => clearTimeout(timer));

    const stdout = truncate(stdoutRaw, MAX_OUTPUT_CHARS);
    const stderr = truncate(stderrRaw, MAX_OUTPUT_CHARS);
    const parts: string[] = [];
    parts.push(`exitCode=${timedOut ? "null" : exitCode}${timedOut ? ` (超时 ${timeoutMs}ms 已终止)` : ""}`);
    if (stdoutRaw) {
      parts.push(`--- stdout ---\n${stdout.text}${stdout.truncated ? "\n…（stdout 已截断）" : ""}`);
    }
    if (stderrRaw) {
      parts.push(`--- stderr ---\n${stderr.text}${stderr.truncated ? "\n…（stderr 已截断）" : ""}`);
    }
    if (parts.length === 1) parts.push("（无输出）");
    const body = parts.join("\n");
    if (timedOut) return `执行失败: 命令超时（${timeoutMs}ms）已终止\n${body}`;
    if (exitCode !== 0) return `执行失败: 命令退出码 ${exitCode}\n${body}`;
    return body;
  },
});
