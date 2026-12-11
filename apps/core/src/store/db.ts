import { Database } from "bun:sqlite";
import { homedir } from "node:os";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * 打开（或创建）核心数据库——会话索引与 checkpoint 共用同一个 sqlite 文件。
 *
 * 路径约定：
 * - `:memory:` → 内存库（测试隔离用，进程退出即消失）；
 * - `~/...` → 展开到用户主目录（默认库 `~/.agent-platform/agent.db` 在此展开）；
 * - 其余 → 视为字面路径。
 * 目录会在连接前自动创建（`mkdirSync recursive`），省去使用方手动建目录。
 *
 * @param path 库文件路径，支持 `:memory:` 与 `~` 前缀。
 * @returns bun:sqlite 的 `Database` 实例（同步 API，见 checkpointer 的说明）。
 *
 * @example
 * ```ts
 * const db = openDatabase(":memory:");          // 测试用内存库
 * const db = openDatabase("~/.agent-platform/agent.db"); // 默认持久化位置
 * ```
 */
export function openDatabase(path: string): Database {
  const resolved = path === ":memory:" ? path : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
  if (resolved !== ":memory:") {
    mkdirSync(dirname(resolved), { recursive: true });
  }
  return new Database(resolved);
}