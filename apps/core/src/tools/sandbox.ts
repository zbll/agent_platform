import { resolve, sep } from "node:path";

/**
 * 沙箱边界。设计文档 §6.2：沙箱在工具实现层强制，模型即使被诱导也不放行。
 * 这里是骨架级实现：路径白名单 + URL 公网校验。细粒度策略在 M2 扩。
 */

/**
 * 把相对路径解析到工作区内。任何 ../ 逃逸到工作区外都会被拒绝。
 * workspace 为空时以当前目录为边界（服务端不允许无边界 + 敏感工具组合）。
 */
export function resolveInWorkspace(
  workspace: string | undefined,
  rawPath: string,
): string {
  const base = resolve(workspace ?? process.cwd());
  const target = resolve(base, rawPath);
  if (target !== base && !target.startsWith(base + sep)) {
    throw new Error(`文件路径超出工作区边界: ${rawPath}`);
  }
  return target;
}

/**
 * URL 公网校验（基础 SSRF 防护）：仅 http/https，拒绝回环/私网/链路本地地址。
 * 说明：解析的是字面 host，防御性 DNS rebinding 需要解析后的 IP 检查，M2 加强。
 */
export function assertPublicUrl(urlStr: string): void {
  const u = new URL(urlStr);
  const proto = u.protocol;
  if (!(proto === "http:" || proto === "https:")) {
    throw new Error(`仅允许 http/https，收到: ${proto}`);
  }
  const host = u.hostname.replace(/^\[|\]$/g, ""); // 去掉 IPv6 方括号
  if (isBlockedHost(host)) {
    throw new Error(`禁止访问内网地址: ${host}`);
  }
}

function isBlockedHost(host: string): boolean {
  // 主机名（localhost）与裸 0.0.0.0
  if (/^(localhost|0(\.0\.0\.0)?)$/i.test(host)) return true;
  // IPv4 私网/回环/链路本地保留段
  if (/^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return true;
  // IPv6 回环 ::1
  if (/^::1$/.test(host)) return true;
  // IPv6 链路本地 fe80::/10（fe80~febf）
  if (/^fe[89ab]/i.test(host)) return true;
  // IPv6 ULA fc00::/7（fc..fd）
  if (/^fc/i.test(host) || /^fd/i.test(host)) return true;
  // 其余一律视为公网（含任意主机名，交由上层 DNS/连接层兜底）
  return false;
}