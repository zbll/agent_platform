import { lookup } from "node:dns/promises";
import { lstatSync, realpathSync } from "node:fs";
import { isIP } from "node:net";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

// 沙箱边界：工具实现层强制执行的路径与网络约束。
//
// 设计原则（architecture.md §6.2）：沙箱在工具实现层强制，而不是只靠提示词
// 约束模型——即使模型被诱导，越界的文件读写 / 内网访问也在落地前被这里拒绝。

/**
 * 把相对路径解析到工作区**内**的绝对路径。
 *
 * 判定分两步，缺一不可：
 * 1. 词法检查：`resolve` 归一化 `..` 后必须落在工作区前缀内；
 * 2. 真实路径检查：解析路径上已有的符号链接 / junction（Windows），
 *    防止工作区内的链接把读写引到工作区外。
 *
 * 目标尚不存在时（如新建文件），解析最近的存在祖先；若目标本身是
 * **悬空符号链接**则直接拒绝——写入会沿链接落到工作区外，而 `realpath`
 * 因目标不存在无法提前发现。
 *
 * @param workspace 工作区目录；`undefined` 时以进程 cwd 为边界
 *                  （服务端约定：不允许"无边界 + 敏感工具"组合，调用方负责把关）。
 * @param rawPath 待解析的相对路径（也接受绝对路径，但必须位于工作区内）。
 * @returns 归一化后的绝对路径（一定位于工作区内）。
 * @throws 路径逃逸出工作区，或目标是指向工作区外的符号链接时抛错。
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
  const base = realpathNearest(resolve(workspace ?? process.cwd()));
  const lexical = resolve(base, rawPath);
  if (!isWithin(base, lexical)) {
    throw new Error(`文件路径超出工作区边界: ${rawPath}`);
  }

  // 目标已存在：以真实路径为准，符号链接指向工作区外时在此拦下。
  const existing = realpathIfExists(lexical);
  if (existing) {
    if (!isWithin(base, existing)) {
      throw new Error(`文件路径超出工作区边界: ${rawPath}`);
    }
    return existing;
  }

  // 目标不存在：悬空符号链接会让后续 write/create 的落点跑到工作区外。
  try {
    if (lstatSync(lexical).isSymbolicLink()) {
      throw new Error(`拒绝通过符号链接访问工作区外路径: ${rawPath}`);
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") throw err;
  }

  // 解析最近的已存在父目录（其间的符号链接同样会被真实化），再拼回剩余部分。
  const parentReal = realpathNearest(dirname(lexical));
  const target = join(parentReal, basename(lexical));
  if (!isWithin(base, target)) {
    throw new Error(`文件路径超出工作区边界: ${rawPath}`);
  }
  return target;
}

// 解析真实路径；路径不存在（含路径中间是文件）时返回 undefined。
function realpathIfExists(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw err;
  }
}

// 解析路径中最近的存在祖先为真实路径，再把不存在的尾段拼回去。
function realpathNearest(path: string): string {
  let current = resolve(path);
  const rest: string[] = [];
  for (;;) {
    const real = realpathIfExists(current);
    if (real) return resolve(real, ...rest);
    const parent = dirname(current);
    if (parent === current) return resolve(current, ...rest);
    rest.unshift(basename(current));
    current = parent;
  }
}

// 判断 target 是否位于 base 内（Windows 下大小写不敏感）。
function isWithin(base: string, target: string): boolean {
  const norm = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
  const rel = relative(norm(base), norm(target));
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

/**
 * URL 公网校验：仅 http/https，拒绝回环 / 私网 / 链路本地 / 保留地址。
 *
 * 与旧版只匹配字面 host 不同，这里会先做 DNS 解析并校验**每个**解析结果，
 * 因此「公网域名指向 127.0.0.1 / 169.254.169.254」也会被拒绝。
 * 调用方（`web_fetch`）还必须以 `redirect: "manual"` 自行跟随重定向，
 * 对每一跳重新校验，避免 302 跳到内网。
 *
 * ⚠️ 已知边界：校验与真正发起请求之间仍可能发生 DNS rebinding（两次解析
 * 结果不同）。Bun 的 fetch 没有暴露自定义 lookup，当前无法把连接钉死在
 * 已校验的 IP 上；这一步属于后续加强项。
 *
 * @param urlStr http/https URL 字符串。
 * @throws 协议不是 http/https、域名无法解析、或任一解析地址落入保留段时抛错。
 *
 * @example
 * ```ts
 * await assertPublicUrl("https://example.com/path");   // 通过
 * await assertPublicUrl("http://127.0.0.1/admin");     // 抛错：回环
 * await assertPublicUrl("file:///etc/passwd");         // 抛错：非 http/https
 * ```
 */
export async function assertPublicUrl(urlStr: string): Promise<void> {
  let url: URL;
  try {
    url = new URL(urlStr);
  } catch {
    throw new Error(`非法 URL: ${urlStr}`);
  }
  const proto = url.protocol;
  if (!(proto === "http:" || proto === "https:")) {
    throw new Error(`仅允许 http/https，收到: ${proto}`);
  }

  const host = url.hostname.replace(/^\[|\]$/g, ""); // 去掉 IPv6 方括号
  if (!host) throw new Error("URL 缺少主机名");

  // 字面 IP 无需解析，直接判定。
  if (isIP(host)) {
    if (isBlockedIp(host)) throw new Error(`禁止访问内网地址: ${host}`);
    return;
  }

  // localhost 及其子域直接拒绝，不依赖系统解析结果。
  if (/^(localhost|.+\.localhost)$/i.test(host)) {
    throw new Error(`禁止访问内网地址: ${host}`);
  }

  let addresses: { address: string }[];
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error(`无法解析域名: ${host}`);
  }
  if (addresses.length === 0) throw new Error(`无法解析域名: ${host}`);

  for (const { address } of addresses) {
    if (isBlockedIp(address)) {
      throw new Error(`禁止访问内网地址: ${host} → ${address}`);
    }
  }
}

/**
 * 判断一个 IP 是否属于禁止访问的保留地址段。
 *
 * 非法 IP 一律视为禁止，避免调用方漏掉解析异常。
 *
 * @param ip IPv4 / IPv6 字面地址。
 * @returns 属于回环、私网、链路本地、组播、文档/基准测试等保留段时为 true。
 */
export function isBlockedIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return isBlockedIpv4(ip);
  if (family === 6) return isBlockedIpv6(ip);
  return true;
}

// IPv4 保留段（RFC 6890 等）。
const BLOCKED_IPV4: [base: string, bits: number][] = [
  ["0.0.0.0", 8], // 本网络 / 未指定
  ["10.0.0.0", 8], // 私网
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // 回环
  ["169.254.0.0", 16], // 链路本地（含云元数据 169.254.169.254）
  ["172.16.0.0", 12], // 私网
  ["192.0.0.0", 24], // IETF 协议分配
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.88.99.0", 24], // 6to4 中继
  ["192.168.0.0", 16], // 私网
  ["198.18.0.0", 15], // 基准测试
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // 组播
  ["240.0.0.0", 4], // 保留（含广播）
];

function isBlockedIpv4(ip: string): boolean {
  const value = ipv4ToInt(ip);
  return BLOCKED_IPV4.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (value & mask) === (ipv4ToInt(base) & mask);
  });
}

function ipv4ToInt(ip: string): number {
  let value = 0;
  for (const part of ip.split(".")) value = ((value << 8) | Number(part)) >>> 0;
  return value;
}

// IPv6 保留段。::/8 已覆盖回环、未指定与 IPv4 映射/兼容地址。
const BLOCKED_IPV6: [prefix: number[], bits: number][] = [
  [[0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], 8], // ::/8
  [[0xfe, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], 10], // fe80::/10 链路本地
  [[0xfe, 0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], 10], // fec0::/10 站点本地（废弃）
  [[0xfc, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], 7], // fc00::/7 ULA
  [[0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], 8], // ff00::/8 组播
  [[0x20, 0x01, 0x0d, 0xb8, 0x00, 0x00, 0x00, 0x00], 32], // 2001:db8::/32 文档
  [[0x20, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], 32], // 2001::/32 Teredo
  [[0x20, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], 16], // 2002::/16 6to4
];

function isBlockedIpv6(ip: string): boolean {
  const bytes = ipv6ToBytes(ip);
  if (!bytes) return true;
  return BLOCKED_IPV6.some(([prefix, bits]) => ipv6HasPrefix(bytes, prefix, bits));
}

// IPv6 文本 → 16 字节；支持 `::` 压缩与末尾内嵌 IPv4。
function ipv6ToBytes(ip: string): number[] | undefined {
  let text = ip.toLowerCase();
  const zone = text.indexOf("%");
  if (zone >= 0) text = text.slice(0, zone);

  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    if (isIP(tail) !== 4) return undefined;
    const [a, b, c, d] = tail.split(".").map(Number);
    const high = (((a << 8) | b) >>> 0).toString(16);
    const low = (((c << 8) | d) >>> 0).toString(16);
    text = `${text.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const [head, rest] = text.split("::");
  const headParts = head ? head.split(":") : [];
  const restParts = rest !== undefined && rest ? rest.split(":") : [];
  const missing = 8 - headParts.length - restParts.length;
  if (rest !== undefined && missing < 0) return undefined;

  const groups =
    rest !== undefined
      ? [...headParts, ...Array<string>(missing).fill("0"), ...restParts]
      : headParts;
  if (groups.length !== 8) return undefined;

  const bytes: number[] = [];
  for (const group of groups) {
    const value = Number.parseInt(group || "0", 16);
    if (!Number.isInteger(value) || value < 0 || value > 0xffff) return undefined;
    bytes.push((value >> 8) & 0xff, value & 0xff);
  }
  return bytes;
}

function ipv6HasPrefix(bytes: number[], prefix: number[], bits: number): boolean {
  let remaining = bits;
  for (let i = 0; remaining > 0 && i < prefix.length; i++) {
    const take = Math.min(8, remaining);
    const mask = take === 8 ? 0xff : (0xff << (8 - take)) & 0xff;
    if ((bytes[i] & mask) !== (prefix[i] & mask)) return false;
    remaining -= take;
  }
  return true;
}
