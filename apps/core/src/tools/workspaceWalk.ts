import { lstat, readdir } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { join, relative, sep } from "node:path";

// 工作区文件遍历：grep / glob 共用的基础层。
//
// 约束（第一版）：
// - 固定忽略常见产物/依赖目录（`.git`、`node_modules`、`dist` 等），不解析 `.gitignore`；
// - 跳过符号链接（避免循环与越界）；
// - 单文件大小上限、文件总数上限，防止大工作区拖垮工具。

export const DEFAULT_IGNORE_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  "vendor",
  ".next",
  ".nuxt",
  ".venv",
  "venv",
  "__pycache__",
  ".idea",
  ".vscode",
  ".turbo",
  ".cache",
]);

export const MAX_FILE_BYTES = 1_000_000;
export const MAX_FILES = 5_000;

export interface WalkOptions {
  /** 单文件大小上限（字节）。 */
  maxFileBytes?: number;
  /** 遍历文件数上限。 */
  maxFiles?: number;
}

export interface WalkedFile {
  /** 绝对路径。 */
  abs: string;
  /** 相对遍历根目录的路径（POSIX 分隔符）。 */
  rel: string;
  /** 文件大小（字节）。 */
  size: number;
}

/**
 * 递归遍历目录，返回符合上限的文本候选文件列表。
 *
 * @param root 遍历根目录（绝对路径）。
 * @param opts 大小/数量上限。
 * @returns 文件列表（按路径字典序）与是否因上限截断。
 */
export async function walkFiles(
  root: string,
  opts?: WalkOptions,
): Promise<{ files: WalkedFile[]; truncated: boolean }> {
  const maxFileBytes = opts?.maxFileBytes ?? MAX_FILE_BYTES;
  const maxFiles = opts?.maxFiles ?? MAX_FILES;
  const files: WalkedFile[] = [];
  let truncated = false;

  const visit = async (dir: string): Promise<void> => {
    if (truncated) return;
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (truncated) return;
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        if (DEFAULT_IGNORE_DIRS.has(e.name)) continue;
        await visit(abs);
        continue;
      }
      // 符号链接既不 isDirectory 也不 isFile，在此被跳过。
      if (!e.isFile()) continue;
      let st: Awaited<ReturnType<typeof lstat>>;
      try {
        st = await lstat(abs);
      } catch {
        continue;
      }
      if (st.size > maxFileBytes) continue;
      if (files.length >= maxFiles) {
        truncated = true;
        return;
      }
      files.push({ abs, rel: relative(root, abs).split(sep).join("/"), size: st.size });
    }
  };

  await visit(root);
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return { files, truncated };
}
