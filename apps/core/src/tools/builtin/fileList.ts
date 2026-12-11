import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { registerTool } from "../registry";
import { resolveInWorkspace } from "../sandbox";

/**
 * 内置工具 `file_list`：列出工作区内目录的文件与子目录。
 *
 * medium 风险（可读出工作区结构，走审批）。路径经沙箱校验，`../` 逃逸被拒。
 * 返回按「目录在前」+ 名称排序，供模型了解工作区再决定读哪些文件。
 */

/** 参数：`dir` 相对工作区根目录，默认 `.`。 */
const FileListSchema = z.object({
  dir: z.string().optional().default("."),
});

registerTool({
  name: "file_list",
  description: "列出工作区内指定目录的文件与子目录（名称、大小、是否目录），用于了解工作区结构后再读文件。",
  schema: FileListSchema,
  risk: "medium",
  run: async (rawArgs, ctx) => {
    const { dir } = FileListSchema.parse(rawArgs);
    const target = resolveInWorkspace(ctx.workspace, dir);
    const entries = await readdir(target, { withFileTypes: true });
    const items = await Promise.all(
      entries.map(async (e) => {
        let isDir = e.isDirectory();
        let size = 0;
        try {
          const st = await stat(join(target, e.name));
          isDir = st.isDirectory();
          size = st.size;
        } catch {
          // 目录项可能瞬时失效，按初始信息兜底
        }
        return { name: e.name, isDir, size };
      }),
    );
    items.sort(
      (a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, "zh-CN"),
    );
    return { path: target, items };
  },
});