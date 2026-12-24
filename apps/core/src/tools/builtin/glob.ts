import { relative, sep } from "node:path";
import { z } from "zod";
import { registerTool } from "../registry";
import { resolveInWorkspace } from "../sandbox";
import { walkFiles } from "../workspaceWalk";

// 内置工具 `glob`：按通配模式查找工作区内的文件路径。
//
// low 风险（只读，路径经工作区沙箱限定）；用 Bun.Glob 匹配（支持 `*` `**` `?`
// 与 `{a,b}`），忽略 `.git` / `node_modules` 等目录，结果按路径排序、上限 500。

const MAX_RESULTS = 500;

const GlobSchema = z.object({
  pattern: z.string().min(1),
  path: z.string().optional(),
});

registerTool({
  name: "glob",
  description:
    "按通配模式查找工作区内的文件（如 **/*.ts、src/**/*.tsx、*.md）。忽略 .git / node_modules 等目录；返回相对路径列表，最多 500 条。",
  schema: GlobSchema,
  risk: "low",
  run: async (rawArgs, ctx) => {
    const { pattern, path } = GlobSchema.parse(rawArgs);
    const target = resolveInWorkspace(ctx.workspace, path ?? ".");
    // 用 realpath 后的工作区根作基准（macOS 上 /var 是 /private/var 的符号链接）。
    const base = ctx.workspace ? resolveInWorkspace(ctx.workspace, ".") : process.cwd();
    // 模式不含 `/` 时按文件名匹配任意深度（`*.md` 匹配 `docs/a.md`）。
    const matcher = pattern.includes("/") ? new Bun.Glob(pattern) : new Bun.Glob(`**/${pattern}`);

    const { files, truncated: walkedTruncated } = await walkFiles(target);
    const matches = files.filter((f) => matcher.match(f.rel));
    const truncated = walkedTruncated || matches.length > MAX_RESULTS;
    return {
      ok: true,
      pattern,
      files: matches
        .slice(0, MAX_RESULTS)
        .map((f) => relative(base, f.abs).split(sep).join("/")),
      count: Math.min(matches.length, MAX_RESULTS),
      truncated,
    };
  },
});
