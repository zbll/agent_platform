import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { setSearchSettings } from "../src/search/settings";
import { getTool } from "../src/tools/registry";
import { parseBingRss, searchWeb } from "../src/tools/builtin/webSearch";

const RSS = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel><title>必应：test</title>
<item><title>OpenAI &amp; ChatGPT</title><link>https://openai.com/?a=1&amp;b=2</link><description>Hello &lt;b&gt;world&lt;/b&gt; &#39;ok&#39;</description></item>
<item><title>第二项</title><link>https://example.com/%E4%BA%8C</link><description>测试 &amp; 描述</description></item>
<item><title>重复</title><link>https://openai.com/?a=1&amp;b=2</link><description>dup</description></item>
</channel></rss>`;

const originalFetch = globalThis.fetch;
const originalProvider = process.env.AGENT_SEARCH_PROVIDER;
const originalTavilyKey = process.env.TAVILY_API_KEY;

function setEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeEach(() => {
  setSearchSettings({});
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  setSearchSettings({});
  setEnv("AGENT_SEARCH_PROVIDER", originalProvider);
  setEnv("TAVILY_API_KEY", originalTavilyKey);
});

describe("web_search", () => {
  it("解析 Bing RSS：实体、去重与截断", () => {
    const results = parseBingRss(RSS, 2);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      title: "OpenAI & ChatGPT",
      url: "https://openai.com/?a=1&b=2",
    });
    expect(results[0]!.snippet).toContain("Hello world");
    expect(results[1]!.title).toBe("第二项");
  });

  it("默认使用 Bing，query 正确编码", async () => {
    setEnv("AGENT_SEARCH_PROVIDER", undefined);
    setEnv("TAVILY_API_KEY", undefined);
    let seen = "";
    globalThis.fetch = (async (input: string | URL | Request) => {
      seen = String(input);
      return new Response(RSS, { status: 200, headers: { "content-type": "text/xml; charset=utf-8" } });
    }) as unknown as typeof fetch;

    const res = await searchWeb("OpenAI 新闻", 1);
    expect(res.ok).toBe(true);
    expect(res.provider).toBe("bing");
    expect(res.results).toHaveLength(1);
    expect(seen).toContain("q=OpenAI+%E6%96%B0%E9%97%BB");
    expect(seen).toContain("format=rss");
  });

  it("设置 TAVILY_API_KEY 后自动使用 Tavily", async () => {
    setEnv("AGENT_SEARCH_PROVIDER", undefined);
    setEnv("TAVILY_API_KEY", "tvly-test");
    let seen = "";
    let captured: RequestInit | undefined;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      seen = String(input);
      captured = init;
      return new Response(
        JSON.stringify({ results: [{ title: "T", url: "https://example.com/t", content: "S" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const res = await searchWeb("hello", 3);
    expect(seen).toBe("https://api.tavily.com/search");
    const headers = (captured?.headers ?? {}) as Record<string, string>;
    expect(headers.authorization).toBe("Bearer tvly-test");
    expect(JSON.parse(String(captured?.body))).toMatchObject({ query: "hello", max_results: 3 });
    expect(res).toMatchObject({ ok: true, provider: "tavily" });
    expect(res.results[0]).toEqual({
      title: "T",
      url: "https://example.com/t",
      snippet: "S",
    });
  });

  it("Tavily 缺 key 时返回明确错误", async () => {
    setEnv("AGENT_SEARCH_PROVIDER", "tavily");
    setEnv("TAVILY_API_KEY", undefined);
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response("");
    }) as unknown as typeof fetch;

    const res = await searchWeb("q", 1);
    expect(res.ok).toBe(false);
    expect(res.error).toContain("Tavily API key");
    expect(called).toBe(false);
  });

  it("使用设置页保存的 Tavily 配置", async () => {
    setEnv("AGENT_SEARCH_PROVIDER", undefined);
    setEnv("TAVILY_API_KEY", undefined);
    setSearchSettings({ provider: "tavily", apiKey: "tvly-saved" });
    let captured: RequestInit | undefined;
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      captured = init;
      return new Response(
        JSON.stringify({ results: [{ title: "T", url: "https://example.com/t", content: "S" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const res = await searchWeb("hello", 1);
    const headers = (captured?.headers ?? {}) as Record<string, string>;
    expect(headers.authorization).toBe("Bearer tvly-saved");
    expect(res).toMatchObject({ ok: true, provider: "tavily" });
  });

  it("环境变量覆盖设置页配置", async () => {
    setEnv("AGENT_SEARCH_PROVIDER", "bing");
    setEnv("TAVILY_API_KEY", undefined);
    setSearchSettings({ provider: "tavily", apiKey: "tvly-saved" });
    let seen = "";
    globalThis.fetch = (async (input: string | URL | Request) => {
      seen = String(input);
      return new Response(RSS, { status: 200, headers: { "content-type": "text/xml" } });
    }) as unknown as typeof fetch;

    const res = await searchWeb("q", 1);
    expect(seen).toContain("bing.com/search");
    expect(res.provider).toBe("bing");
  });

  it("未知 provider 返回错误", async () => {
    setEnv("AGENT_SEARCH_PROVIDER", "google");
    setEnv("TAVILY_API_KEY", undefined);
    const res = await searchWeb("q", 1);
    expect(res.ok).toBe(false);
    expect(res.error).toContain("google");
  });

  it("注册为低风险工具", () => {
    expect(getTool("web_search")?.risk).toBe("low");
  });
});
