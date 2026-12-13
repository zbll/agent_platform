import { z } from "zod";
import { getSearchSettings } from "../../search/settings";
import { registerTool } from "../registry";

// 内置工具 `web_search`：搜索公开网页，返回标题/链接/摘要。
//
// - 默认走 Bing RSS（无需 key）；设置页配上 Tavily key 后自动切 Tavily，
//   也可用 AGENT_SEARCH_PROVIDER=bing|tavily 显式指定。
// - 环境变量优先于设置页保存的配置。
// - 只返回轻量结果；全文由模型按 URL 继续调用 `web_fetch`（那里有 SSRF 防护）。
// - 低风险只读，自动放行。

const TIMEOUT_MS = 12_000;
const MAX_RESULTS = 10;
const SNIPPET_LIMIT = 500;
const BING_SEARCH_URL = "https://www.bing.com/search";
const TAVILY_SEARCH_URL = "https://api.tavily.com/search";

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchResponse {
  ok: boolean;
  provider: string;
  query: string;
  results: SearchResult[];
  error?: string;
}

const WebSearchSchema = z.object({
  query: z.string().trim().min(1).max(400),
  maxResults: z.number().int().min(1).max(MAX_RESULTS).default(5),
});

function decodeXml(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number(dec);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function cleanText(input: string, limit: number): string {
  const text = decodeXml(input)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function extractTag(block: string, tag: string): string {
  const match = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return match?.[1] ?? "";
}

function normalizeUrl(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

/**
 * 解析 Bing RSS，去重并按顺序截取前 `maxResults` 条。
 *
 * @param xml RSS 内容。
 * @param maxResults 最多返回条数。
 * @returns 标题、链接、纯文本摘要。
 */
export function parseBingRss(xml: string, maxResults: number): SearchResult[] {
  const results: SearchResult[] = [];
  const seen = new Set<string>();
  for (const match of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const block = match[1] ?? "";
    const title = cleanText(extractTag(block, "title"), 300);
    const url = normalizeUrl(decodeXml(extractTag(block, "link")).trim());
    if (!title || !url || seen.has(url)) continue;
    seen.add(url);
    results.push({
      title,
      url,
      snippet: cleanText(extractTag(block, "description"), SNIPPET_LIMIT),
    });
    if (results.length >= maxResults) break;
  }
  return results;
}

function tavilyKey(): string | undefined {
  const key = (process.env.TAVILY_API_KEY ?? "").trim() || getSearchSettings().apiKey?.trim();
  return key || undefined;
}

function resolveProvider(): string {
  const explicit =
    (process.env.AGENT_SEARCH_PROVIDER ?? "").trim().toLowerCase() ||
    (getSearchSettings().provider ?? "").trim().toLowerCase();
  if (explicit) return explicit;
  return tavilyKey() ? "tavily" : "bing";
}

async function bingSearch(query: string, maxResults: number): Promise<SearchResponse> {
  const url = new URL(BING_SEARCH_URL);
  url.searchParams.set("q", query);
  url.searchParams.set("format", "rss");
  const res = await fetch(url, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      "user-agent": "agent-platform-core/0.1",
      accept: "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
    },
  });
  if (!res.ok) {
    return { ok: false, provider: "bing", query, results: [], error: `Bing HTTP ${res.status}` };
  }
  const contentType = res.headers.get("content-type") ?? "";
  const xml = await res.text();
  if (!contentType.includes("xml") && !xml.includes("<rss")) {
    return {
      ok: false,
      provider: "bing",
      query,
      results: [],
      error: "Bing 未返回 RSS（可能被拦截或需要同意页）",
    };
  }
  return { ok: true, provider: "bing", query, results: parseBingRss(xml, maxResults) };
}

async function tavilySearch(
  query: string,
  maxResults: number,
  apiKey: string,
): Promise<SearchResponse> {
  const res = await fetch(TAVILY_SEARCH_URL, {
    method: "POST",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
      "user-agent": "agent-platform-core/0.1",
    },
    body: JSON.stringify({
      query,
      max_results: maxResults,
      search_depth: "basic",
      include_answer: false,
      include_raw_content: false,
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    return {
      ok: false,
      provider: "tavily",
      query,
      results: [],
      error: `Tavily HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`,
    };
  }
  const data = (await res.json()) as {
    results?: { title?: unknown; url?: unknown; content?: unknown }[];
  };
  const results: SearchResult[] = [];
  const seen = new Set<string>();
  for (const item of data.results ?? []) {
    const title = cleanText(String(item.title ?? ""), 300);
    const url = normalizeUrl(String(item.url ?? "").trim());
    if (!title || !url || seen.has(url)) continue;
    seen.add(url);
    results.push({
      title,
      url,
      snippet: cleanText(String(item.content ?? ""), SNIPPET_LIMIT),
    });
    if (results.length >= maxResults) break;
  }
  return { ok: true, provider: "tavily", query, results };
}

/**
 * 搜索公开网页。
 *
 * @param query 搜索词。
 * @param maxResults 最多返回条数（1–10）。
 * @returns 统一的结果结构；失败时 `ok=false` 并带 `error`。
 */
export async function searchWeb(query: string, maxResults = 5): Promise<SearchResponse> {
  const provider = resolveProvider();
  if (provider !== "bing" && provider !== "tavily") {
    return {
      ok: false,
      provider,
      query,
      results: [],
      error: `未知搜索 provider: ${provider}（可选 bing / tavily）`,
    };
  }
  try {
    if (provider === "tavily") {
      const apiKey = tavilyKey();
      if (!apiKey) {
        return {
          ok: false,
          provider,
          query,
          results: [],
          error: "未配置 Tavily API key（请在设置页填写，或改用 Bing）",
        };
      }
      return await tavilySearch(query, maxResults, apiKey);
    }
    return await bingSearch(query, maxResults);
  } catch (err) {
    return {
      ok: false,
      provider,
      query,
      results: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

registerTool({
  name: "web_search",
  description:
    "搜索公开网页，返回标题、链接和摘要。适合先搜索资料，再对结果 URL 使用 web_fetch 读取全文。",
  schema: WebSearchSchema,
  risk: "low",
  run: async (rawArgs) => {
    const { query, maxResults } = WebSearchSchema.parse(rawArgs);
    return searchWeb(query, maxResults);
  },
});
