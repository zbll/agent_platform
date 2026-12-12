import { describe, expect, it } from "bun:test";
import { computeContextStats, contextWindowFor, countTokens } from "../src/context";
import { loadConfig } from "../src/config";
import { AgentRuntime } from "../src/server/runtime";

describe("上下文占用估算", () => {
  it("按模型名推断上下文窗口", () => {
    expect(contextWindowFor("claude-sonnet-5-5")).toBe(200_000);
    expect(contextWindowFor("deepseek-chat")).toBe(64_000);
    expect(contextWindowFor("gpt-4o-mini")).toBe(128_000);
    expect(contextWindowFor("unknown-model")).toBe(128_000);
  });

  it("统计消息 / 工具 / 系统提示并给出百分比", () => {
    const stats = computeContextStats({
      sessionId: "s1",
      model: "claude-sonnet-5-5",
      messages: ["user: 你好", "assistant: 你好！有什么可以帮你的吗？"],
      tools: [{ name: "web_fetch", description: "抓取网页", parameters: { type: "object" } }],
      systemPrompt: "你是一个办公助手。",
    });
    const byKey = (key: string) => stats.categories.find((c) => c.key === key)!;
    expect(byKey("messages").tokens).toBeGreaterThan(0);
    expect(byKey("tools").tokens).toBeGreaterThan(0);
    expect(byKey("system").tokens).toBeGreaterThan(0);
    expect(stats.usedTokens).toBe(
      byKey("messages").tokens + byKey("tools").tokens + byKey("system").tokens,
    );
    expect(stats.percent).toBeGreaterThan(0);
    expect(stats.percent).toBeLessThan(100);
    expect(stats.contextWindow).toBe(200_000);
  });

  it("空会话不含消息 token", () => {
    const stats = computeContextStats({ sessionId: "s2", model: "mock-default", messages: [], tools: [] });
    expect(stats.categories.find((c) => c.key === "messages")?.tokens).toBe(0);
    expect(countTokens("中文测试")).toBeGreaterThan(0);
  });

  it("优先使用 provider 返回的上下文窗口", () => {
    const stats = computeContextStats({
      sessionId: "s3",
      model: "mock-default",
      messages: ["user: hi"],
      tools: [],
      contextWindow: 1_048_576,
    });
    expect(stats.contextWindow).toBe(1_048_576);
  });

  it("runtime 缓存模型列表返回的上下文窗口", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ data: [{ id: "m1", context_window: 1_048_576 }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;
    const rt = new AgentRuntime(
      {
        ...loadConfig({}),
        provider: "openai-compatible",
        model: "m1",
        baseUrl: "https://x.test",
        apiKey: "test",
      },
      { dbPath: ":memory:" },
    );
    try {
      const res = await rt.listModels({ provider: "openai-compatible", baseUrl: "https://x.test" });
      expect(res.contextWindows?.m1).toBe(1_048_576);
      const session = rt.createSession();
      const stats = await rt.contextStats(session.id);
      expect(stats.contextWindow).toBe(1_048_576);
    } finally {
      globalThis.fetch = original;
      rt.close();
    }
  });

  it("runtime 能读取会话消息并产出统计", async () => {
    const rt = new AgentRuntime({ ...loadConfig({}), provider: "mock" }, { dbPath: ":memory:" });
    try {
      const session = rt.createSession();
      await rt.invoke(session.id, "你好", () => {});
      const stats = await rt.contextStats(session.id);
      expect(stats.sessionId).toBe(session.id);
      expect(stats.usedTokens).toBeGreaterThan(0);
      expect(stats.categories.find((c) => c.key === "messages")?.tokens).toBeGreaterThan(0);
      // 用户消息与 agent 最终答复都带时间戳
      const history = await rt.messages(session.id);
      expect(history.find((m) => m.role === "user")?.ts).toBeTruthy();
      expect(history.filter((m) => m.role === "assistant").at(-1)?.ts).toBeTruthy();
    } finally {
      rt.close();
    }
  });
});
