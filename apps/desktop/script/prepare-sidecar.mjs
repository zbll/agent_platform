import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * 为 Tauri sidecar 准备 core 可执行文件。
 *
 * Tauri 要求 externalBin 以 `<名字>-<target-triple>[.exe]` 命名放在
 * `src-tauri/binaries/`。本脚本先编译 core，再按当前平台复制成该名字，
 * 由 `dev:shell` / `build:shell` 在启动 Tauri 前调用。
 */

const TRIPLES = {
  "win32-x64": "x86_64-pc-windows-msvc",
  "win32-arm64": "aarch64-pc-windows-msvc",
  "darwin-x64": "x86_64-apple-darwin",
  "darwin-arm64": "aarch64-apple-darwin",
  "linux-x64": "x86_64-unknown-linux-gnu",
  "linux-arm64": "aarch64-unknown-linux-gnu",
};

const key = `${process.platform}-${process.arch}`;
const triple = TRIPLES[key];
if (!triple) {
  console.error(`[prepare-sidecar] 不支持的平台: ${key}`);
  process.exit(1);
}

const desktopDir = resolve(import.meta.dirname, "..");
const coreDir = resolve(desktopDir, "../core");
const exe = process.platform === "win32" ? ".exe" : "";

console.log(`[prepare-sidecar] 编译 core sidecar（${triple}）…`);
execFileSync("bun", ["run", "--cwd", coreDir, "build:sidecar"], { stdio: "inherit" });

const src = join(coreDir, "dist", `agent-core${exe}`);
const destDir = join(desktopDir, "src-tauri", "binaries");
const dest = join(destDir, `agent-core-${triple}${exe}`);
mkdirSync(destDir, { recursive: true });
copyFileSync(src, dest);
console.log(`[prepare-sidecar] 已就绪: ${dest}`);
