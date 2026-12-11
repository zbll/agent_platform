import { z } from "zod";
import { registerTool } from "../registry";
import { assertPublicUrl } from "../sandbox";

/** 抓取公网网页文本。低风险：只读，直接放行。 */
const WebFetchSchema = z.object({
  url: z.string().url(),
  /** 预留：是否只取正文片段。M2 用纯文本抽取库完善。 */
  maxLength: z.number().int().min(100).max(50_000).default(5_000),
});

registerTool({
  name: "web_fetch",
  description: "抓取指定公网网页的纯文本内容，供信息收集使用。仅接受 http/https 公网地址。",
  schema: WebFetchSchema,
  risk: "low",
  run: async (rawArgs) => {
    const { url, maxLength } = WebFetchSchema.parse(rawArgs);
    assertPublicUrl(url);
    const res = await fetch(url, {
      signal: AbortSignal.timeout(15_000),
      headers: { "user-agent": "agent-platform-core/0.1" },
    });
    if (!res.ok) {
      return { ok: false, status: res.status, text: `HTTP ${res.status}` };
    }
    const text = await res.text();
    return { ok: true, status: res.status, text: text.slice(0, maxLength) };
  },
});