import { z } from "zod";
import { registerTool } from "../registry";
import { assertPublicUrl } from "../sandbox";

// 内置工具 `web_fetch`：抓取公网网页纯文本。
//
// - 定位：网页调研/信息收集（低风险，只读，自动放行）；
// - 防护：每一跳都经 `assertPublicUrl` 校验（DNS 解析结果 + 保留地址），
//   重定向手动跟随并重新校验，避免公网地址 302 到内网（SSRF）；
// - 不需要 key，整体 15s 超时防挂起；正文按 `maxLength` 截断读取。

const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 15_000;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

/** 参数 schema：url 必填合法 http(s)；maxLength 限制截断长度。 */
const WebFetchSchema = z.object({
  url: z.string().url(),
  /** 预留：是否只取正文片段。M2 用纯文本抽取库完善。 */
  maxLength: z.number().int().min(100).max(50_000).default(5_000),
});

/**
 * 抓取一个 URL 的文本，手动跟随最多 {@link MAX_REDIRECTS} 次重定向。
 *
 * 每一跳都重新做公网校验——这是 SSRF 防护的关键：只校验初始 URL 时，
 * 攻击者可用公网 URL 返回 `302 Location: http://169.254.169.254/` 绕过。
 *
 * @param url 起始 URL（调用前已通过 schema 校验为合法 URL）。
 * @param maxLength 正文最大字符数。
 * @returns 最终状态码、正文与最终 URL。
 * @throws 任一跳不是 http/https、解析到保留地址、或重定向次数超限时抛错。
 */
async function fetchText(
  url: string,
  maxLength: number,
): Promise<{ ok: boolean; status: number; text: string; url: string }> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let current = url;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicUrl(current);
    const res = await fetch(current, {
      signal,
      redirect: "manual",
      headers: { "user-agent": "agent-platform-core/0.1" },
    });

    if (!REDIRECT_STATUS.has(res.status)) {
      if (!res.ok) {
        return { ok: false, status: res.status, text: `HTTP ${res.status}`, url: current };
      }
      return {
        ok: true,
        status: res.status,
        text: await readTextLimited(res, maxLength),
        url: current,
      };
    }

    const location = res.headers.get("location");
    if (!location) {
      return {
        ok: false,
        status: res.status,
        text: `HTTP ${res.status}（缺少 Location）`,
        url: current,
      };
    }
    if (hop === MAX_REDIRECTS) {
      throw new Error(`重定向次数超过 ${MAX_REDIRECTS} 次`);
    }
    current = new URL(location, current).toString();
  }

  throw new Error("重定向处理失败");
}

// 按字符预算读取正文，避免把超大响应整个读进内存。
async function readTextLimited(res: Response, maxLength: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (text.length < maxLength) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return text.slice(0, maxLength);
}

registerTool({
  name: "web_fetch",
  description: "抓取指定公网网页的纯文本内容，供信息收集使用。仅接受 http/https 公网地址。",
  schema: WebFetchSchema,
  risk: "low",
  run: async (rawArgs) => {
    const { url, maxLength } = WebFetchSchema.parse(rawArgs);
    return fetchText(url, maxLength);
  },
});
