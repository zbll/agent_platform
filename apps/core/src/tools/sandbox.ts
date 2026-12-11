import { resolve, sep } from "node:path";

/**
 * 沙箱边界：工具实现层强制执行的路径与网络约束。
 *
 * 设计原则（architecture.md §6.2）：沙箱在**工具实现层**强制，而不是只靠提示词
 * 约束模型——即使模型被诱导，越界的文件读写 / 内网访问也在落地前被这里拒绝。
 * 本文件是骨架级实现（路径白名单 + URL 公网校验），细粒策略在 M2/M4 扩展。
 */

/**
 * 把相对路径解析到工作区**内**的绝对路径。
 *
 * 任何经 `..` 逃逸到工作区外的尝试都会被拒绝。判定基于解析后的前缀比较，
 * 而不是字符串拼缀——`resolve` 会先归一化 `./`、`../` 与分隔符，再从归一化的
 * 结果判断边界，因此 `sub/../../x` 这类组合逃逸也无法绕过。
 *
 * @param workspace 工作区目录；`undefined` 时以进程 cwd 为边界
 *                  （服务端约定：不允许"无边界 + 敏感工具"组合，调用方负责把关）。
 * @param rawPath 待解析的相对路径。
 * @returns 归一化后的绝对路径（一定位于工作区内）。
 * @throws 路径逃逸出工作区时抛错。
 *
 * @example
 * ```ts
 * resolveInWorkspace("/tmp/ws", "a.txt");          // → /tmp/ws/a.txt
 * resolveInWorkspace("/tmp/ws", "sub/./b.txt");    // → /tmp/ws/sub/b.txt（归一化）
 * resolveInWorkspace("/tmp/ws", "sub/../../secret.txt"); // 抛错：越界
 * ```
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
 * URL 公网校验（基础 SSRF 防护）：仅 http/https，拒绝回环 / 私网 / 链路本地地址。
 *
 * **为什么拒绝这些段**：`web_fetch` 这类工具若放行内网地址，模型或被诱导的
 * 请求就可能打到 `127.0.0.1`（本机服务）、`169.254.169.254`（云厂商元数据
 * 服务）等敏感目标。开放段以外的默认放行，交由上层 DNS/连接层兜底。
 *
 * ⚠️ 已知边界：当前解析的是**字面 host**（正则匹配文本），对「指向内网 IP 的
 * 公网域名」这类 DNS rebinding 场景没有防护——防御性检查需要解析后的 IP，
 * 属 M2 加强项。
 *
 * @param urlStr http/https URL 字符串。
 * @throws 协议不是 http/https、或 host 落入保留段（localhost、IPv4 私网/回环/
 *         链路本地、IPv6 ::1、fe80/ fc00 段）时抛错。
 *
 * @example
 * ```ts
 * assertPublicUrl("https://example.com/path");   // 通过
 * assertPublicUrl("http://127.0.0.1/admin");     // 抛错：回环
 * assertPublicUrl("file:///etc/passwd");         // 抛错：非 http/https
 * ```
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

/**
 * 判断主机文本是否落入禁止访问段。命中的段：
 * - `localhost` / 裸 `0` / `0.0.0.0`；
 * - IPv4 私网与回环：10/8、127/8、169.254/16、192.168/16、172.16-31/12；
 * - IPv6 回环 `::1`、链路本地 `fe80::/10`（fe8~feb）、ULA `fc00::/7`（fc..fd）。
 * 其余一律视为公网。
 */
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