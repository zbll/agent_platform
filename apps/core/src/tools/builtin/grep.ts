import { readFile, stat } from "node:fs/promises";
import { relative, sep } from "node:path";
import { z } from "zod";
import { registerTool } from "../registry";
import { resolveInWorkspace } from "../sandbox";
import { walkFiles } from "../workspaceWalk";

// 内置工具 `grep`：按正则搜索工作区文本文件内容。
//
// low 风险（只读，路径经工作区沙箱限定）；纯 JS 实现，不依赖系统 ripgrep。
// 默认忽略 `.git` / `node_modules` 等目录，跳过符号链接与超 1MB 的大文件。

const GrepSchema = z.object({
  pattern: z.string().min(1),
  path: z.string().optional(),
  glob: z.string().optional(),
  output_mode: z.enum(["files_with_matches", "content"]).default("files_with_matches"),
  head_limit: z.number().int().min(1).max(500).default(100),
  case_insensitive: z.boolean().default(false),
});

registerTool({
  name: "grep",
  description:
    "在工作区文本文件中按正则搜索内容（忽略 .git/node_modules 等目录）。output_mode=files_with_matches 返回命中的文件；content 返回「文件:行号:匹配行」。可用 glob 过滤文件名（如 *.ts）。",
  schema: GrepSchema,
  risk: "low",
  run: async (rawArgs, ctx) => {
    const { pattern, path, glob, output_mode, head_limit, case_insensitive } =
      GrepSchema.parse(rawArgs);
    const target = resolveInWorkspace(ctx.workspace, path ?? ".");
    const st = await stat(target).catch(() => undefined);
    if (!st) throw new Error(`路径不存在: ${path ?? "."}`);
    let re: RegExp;
    try {
      re = new RegExp(pattern, case_insensitive ? "i" : "");
    } catch (err) {
      throw new Error(`非法正则表达式: ${(err as Error).message}`);
    }
    const globMatcher = glob ? new Bun.Glob(glob) : undefined;
    // glob 不带 `/` 时按文件名匹配任意深度（`*.ts` 匹配 `sub/a.ts`）。
    const anyDepthMatcher =
      glob && !glob.includes("/") ? new Bun.Glob(`**/${glob}`) : undefined;
    const matchesGlob = (rel: string) =>
      !globMatcher ||
      globMatcher.match(rel) ||
      globMatcher.match(rel.split("/").pop() ?? "") ||
      !!anyDepthMatcher?.match(rel);
    const base = ctx.workspace ? resolveInWorkspace(ctx.workspace, ".") : process.cwd();

    // 候选文件：单文件直接搜；目录先遍历再过滤。
    let candidates: { abs: string; rel: string }[];
    let truncated = false;
    if (st.isDirectory()) {
      const walked = await walkFiles(target);
      truncated = walked.truncated;
      candidates = walked.files.filter((f) => matchesGlob(f.rel));
    } else {
      candidates = [{ abs: target, rel: relative(base, target).split(sep).join("/") || target }];
    }

    const hitFiles: string[] = [];
    const contentLines: string[] = [];
    for (const f of candidates) {
      const text = await readFile(f.abs, "utf8").catch(() => undefined);
      if (text === undefined || text.includes("\0")) continue;
      const lines = text.split(/\r?\n/);
      let matchedThisFile = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (!re.test(line)) continue;
        matchedThisFile = true;
        if (output_mode === "content") {
          if (contentLines.length >= head_limit) {
            truncated = true;
            break;
          }
          contentLines.push(`${f.rel}:${i + 1}:${line.trim().slice(0, 300)}`);
        } else {
          break;
        }
      }
      if (matchedThisFile) {
        hitFiles.push(f.rel);
        if (output_mode === "files_with_matches" && hitFiles.length >= head_limit) {
          truncated = true;
          break;
        }
      }
      if (truncated) break;
    }

    if (output_mode === "files_with_matches") {
      return { ok: true, files: hitFiles, truncated };
    }
    return { ok: true, content: contentLines.join("\n"), count: contentLines.length, truncated };
  },
});
