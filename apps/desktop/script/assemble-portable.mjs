import { copyFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * 把已编译的 sidecar 复制到 release exe 同目录，形成可直接运行的便携版。
 * `build:portable` 会在 `tauri build --no-bundle` 之后自动调用本脚本。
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
  console.error(`[assemble-portable] 不支持的平台: ${key}`);
  process.exit(1);
}
if (process.platform === "darwin") {
  console.error("[assemble-portable] macOS 请用 bun run shell:mac 产出 .app / .dmg；便携版仅用于 Windows");
  process.exit(1);
}

const exe = process.platform === "win32" ? ".exe" : "";
const desktopDir = resolve(import.meta.dirname, "..");
const src = join(desktopDir, "src-tauri", "binaries", `agent-core-${triple}${exe}`);
const releaseDir = join(desktopDir, "src-tauri", "target", "release");
const dest = join(releaseDir, `agent-core${exe}`);
const app = join(releaseDir, `agent-platform${exe}`);

if (!existsSync(src)) {
  console.error(`[assemble-portable] 缺少 sidecar: ${src}\n先运行 bun run prepare:sidecar`);
  process.exit(1);
}
if (!existsSync(app)) {
  console.error(`[assemble-portable] 缺少应用: ${app}\n先运行 tauri build --no-bundle`);
  process.exit(1);
}

try {
  copyFileSync(src, dest);
} catch (err) {
  console.error(`[assemble-portable] 复制失败（应用可能正在运行）: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
}

console.log(`[assemble-portable] 完成: ${app}`);
console.log(`[assemble-portable] sidecar: ${dest}`);
console.log("[assemble-portable] 建议从仓库根目录启动该 exe，保证 MCP 相对路径可解析。");
