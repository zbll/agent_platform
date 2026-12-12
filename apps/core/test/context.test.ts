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
