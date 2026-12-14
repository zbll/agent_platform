import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { basename, extname, join, resolve } from "node:path";

// 把 Tauri 的安装包构建产物复制到仓库根目录的 outputs/。
//
// 用法：
//   bun script/collect-outputs.mjs              # 收集 MSI / NSIS / DMG 等安装包
//   bun script/collect-outputs.mjs --portable   # 额外收集便携版 exe + sidecar（Windows）
//
// macOS 上还会把 bundle/macos 下的 .app 打成
// `agent-platform-<ver>-macos-<arm64|x64>.zip` 作为便携产物。
// 交叉构建（MAC_TARGET=<triple>）时从 target/<triple>/release 读取产物。
//
// 构建脚本（build:shell / build:shell:nsis / build:portable / build:mac）会在产出后自动调用。
// outputs/ 已加入 .gitignore，避免把几十 MB 的二进制提交进仓库。

const desktopDir = resolve(import.meta.dirname, "..");
const rootDir = resolve(desktopDir, "../..");
// macOS 交叉构建时 Tauri 输出到 target/<triple>/release；本机构建仍为 target/release。
const targetTriple = process.env.MAC_TARGET?.trim();
const releaseDir = join(desktopDir, "src-tauri", "target", targetTriple ?? "", "release");
const bundleDir = join(releaseDir, "bundle");
const outDir = join(rootDir, "outputs");
const portable = process.argv.includes("--portable");
const exe = process.platform === "win32" ? ".exe" : "";

/** macOS 产物的架构后缀：优先取交叉构建目标，否则取当前机器架构。 */
function macArchLabel() {
  if (targetTriple === "x86_64-apple-darwin") return "x64";
  if (targetTriple === "aarch64-apple-darwin") return "arm64";
  return process.arch === "x64" ? "x64" : "arm64";
}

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

// macOS：.app 是目录，用 ditto 打成 zip 作为便携产物（dmg 已由上面的目录扫描收集）。
// ditto 能保留符号链接与文件权限，zip 解开后仍可直接运行。
if (process.platform === "darwin") {
  const macDir = join(bundleDir, "macos");
  if (existsSync(macDir)) {
    const { version } = JSON.parse(
      readFileSync(join(desktopDir, "src-tauri", "tauri.conf.json"), "utf8"),
    );
    for (const name of readdirSync(macDir)) {
      if (!name.endsWith(".app")) continue;
      const src = join(macDir, name);
      if (!statSync(src).isDirectory()) continue;
      const zipName = `agent-platform-${version}-macos-${macArchLabel()}.zip`;
      const dest = join(outDir, zipName);
      execFileSync("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", src, dest]);
      const size = (statSync(dest).size / 1024 / 1024).toFixed(1);
      console.log(`[collect-outputs] ${zipName} (${size} MiB)`);
      copied++;
    }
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
