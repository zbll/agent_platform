import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
} from "node:fs";
import { basename, extname, join, resolve } from "node:path";

// 把 Tauri 的安装包构建产物复制到仓库根目录的 outputs/。
//
// 用法：
//   bun script/collect-outputs.mjs              # 收集 MSI / NSIS 等安装包
//   bun script/collect-outputs.mjs --portable   # 额外收集便携版 exe + sidecar
//
// 构建脚本（build:shell / build:shell:nsis / build:portable）会在产出后自动调用。
// outputs/ 已加入 .gitignore，避免把几十 MB 的二进制提交进仓库。

const desktopDir = resolve(import.meta.dirname, "..");
const rootDir = resolve(desktopDir, "../..");
const bundleDir = join(desktopDir, "src-tauri", "target", "release", "bundle");
const releaseDir = join(desktopDir, "src-tauri", "target", "release");
const outDir = join(rootDir, "outputs");
const portable = process.argv.includes("--portable");
const exe = process.platform === "win32" ? ".exe" : "";

// Tauri 各平台安装包所在的 bundle 子目录与扩展名。
const INSTALLER_DIRS = ["msi", "nsis", "dmg", "deb", "appimage", "rpm"];
const INSTALLER_EXTS = new Set([".msi", ".exe", ".dmg", ".deb", ".rpm", ".appimage"]);

/**
 * 复制一个文件到目标目录并打印大小。
 *
 * @param {string} src 源文件。
 * @param {string} dir 目标目录。
 */
function copyTo(src, dir) {
  const name = basename(src);
  const dest = join(dir, name);
  copyFileSync(src, dest);
  const size = (statSync(dest).size / 1024 / 1024).toFixed(1);
  console.log(`[collect-outputs] ${name} (${size} MiB)`);
}

mkdirSync(outDir, { recursive: true });
let copied = 0;

for (const sub of INSTALLER_DIRS) {
  const dir = join(bundleDir, sub);
  if (!existsSync(dir)) continue;
  for (const name of readdirSync(dir)) {
    const src = join(dir, name);
    if (!statSync(src).isFile()) continue;
    if (!INSTALLER_EXTS.has(extname(name).toLowerCase())) continue;
    copyTo(src, outDir);
    copied++;
  }
}

if (portable) {
  const portableDir = join(outDir, "portable");
  const app = join(releaseDir, `agent-platform${exe}`);
  const sidecar = join(releaseDir, `agent-core${exe}`);
  if (existsSync(app) && existsSync(sidecar)) {
    mkdirSync(portableDir, { recursive: true });
    copyTo(app, portableDir);
    copyTo(sidecar, portableDir);
    copied += 2;
  } else {
    console.warn("[collect-outputs] 未找到便携版 exe/sidecar，跳过 portable");
  }
}

if (copied === 0) {
  console.error(
    "[collect-outputs] 未找到可收集的构建产物，请先运行 bun run shell:build 或 bun run shell:portable",
  );
  process.exit(1);
}

console.log(`[collect-outputs] 完成：${copied} 个文件 → ${outDir}`);
