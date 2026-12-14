import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

/**
 * macOS 发版构建：编译 sidecar → Tauri 打包 .app + .dmg → 收集到 outputs/。
 *
 * 用法：
 *   bun run shell:mac                                 # 当前机器架构（Apple Silicon → arm64，Intel → x64）
 *   MAC_TARGET=x86_64-apple-darwin bun run shell:mac  # 交叉构建 Intel 版（Apple Silicon 上）
 *
 * 交叉构建需要先 `rustup target add <triple>`，且 bun 能下载目标运行时。
 */

const MAC_TARGETS = new Set(["x86_64-apple-darwin", "aarch64-apple-darwin"]);

if (process.platform !== "darwin") {
  console.error("[build-mac] 仅支持在 macOS 上执行");
  process.exit(1);
}

const target = process.env.MAC_TARGET?.trim();
if (target && !MAC_TARGETS.has(target)) {
  console.error(`[build-mac] 不支持的 MAC_TARGET: ${target}（可选 aarch64-apple-darwin / x86_64-apple-darwin）`);
  process.exit(1);
}

const desktopDir = resolve(import.meta.dirname, "..");
const run = (cmd, args) =>
  execFileSync(cmd, args, { cwd: desktopDir, stdio: "inherit", env: process.env });

run("bun", ["run", "prepare:sidecar"]);
run("bunx", [
  "tauri",
  "build",
  "--bundles",
  "app,dmg",
  ...(target ? ["--target", target] : []),
]);
run("bun", ["run", "collect:outputs"]);

console.log("[build-mac] 完成：.dmg 与 .app zip 已收集到仓库根目录 outputs/");
