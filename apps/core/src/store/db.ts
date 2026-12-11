import { Database } from "bun:sqlite";
import { homedir } from "node:os";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

/** 打开（或创建）核心数据库。支持 "~" 前缀与 ":memory:"。 */
export function openDatabase(path: string): Database {
  const resolved = path === ":memory:" ? path : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
  if (resolved !== ":memory:") {
    mkdirSync(dirname(resolved), { recursive: true });
  }
  return new Database(resolved);
}