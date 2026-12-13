import { describe, expect, it } from "bun:test";
import { AIMessage, HumanMessage, SystemMessage, type BaseMessage } from "@langchain/core/messages";
import { buildGraph } from "../src/agent/graph";
import {
  buildModelView,
  effectiveTokens,
  planCompaction,
  planForcedCompaction,
  summarizeMessages,
} from "../src/agent/compaction";
import { loadConfig } from "../src/config";
import { createMockChatModel } from "../src/providers/mock";
import { AgentRuntime } from "../src/server/runtime";

/** 一对用户/助手历史消息（带足够长度触发压缩）。 */
function historyPair(index: number): BaseMessage[] {
  const filler = "内容".repeat(40);
  return [
    new HumanMessage(`历史用户 ${index} ${filler}`),
    new AIMessage(`历史回答 ${index} ${filler}`),
  ];
}

describe("长会话压缩", () => {
  it("未超过阈值时不压缩", () => {
    const messages = [new HumanMessage("你好"), new AIMessage("你好，有什么可以帮你？")];
    expect(
      planCompaction({ messages, summaryCount: 0, contextWindow: 128_000 }),
    ).toBeNull();
  });

  it("超过阈值时从用户消息处切开，保留最近消息", () => {
    const messages = Array.from({ length: 10 }, (_, i) => historyPair(i)).flat();
    const plan = planCompaction({
      messages,
      summaryCount: 0,
      contextWindow: 300,
      ratio: 0.4,
    });
    expect(plan).not.toBeNull();
    expect(plan!.cutoff).toBeGreaterThan(0);
    expect(plan!.cutoff).toBeLessThan(messages.length);
    expect(messages[plan!.cutoff]).toBeInstanceOf(HumanMessage);
    expect(plan!.messagesToSummarize.length).toBe(plan!.cutoff);

    // 摘要 + 最近消息应显著小于完整历史。
    expect(effectiveTokens(messages, "摘要", plan!.cutoff)).toBeLessThan(
      effectiveTokens(messages, undefined, 0),
    );
  });

  it("已压缩过的前缀不会重复摘要", () => {
    const messages = Array.from({ length: 10 }, (_, i) => historyPair(i)).flat();
    const first = planCompaction({
      messages,
      summaryCount: 0,
      contextWindow: 300,
      ratio: 0.4,
    })!;
    const next = planCompaction({
      messages: [...messages, ...historyPair(99)],
      summary: "已有摘要",
      summaryCount: first.cutoff,
      contextWindow: 300,
      ratio: 0.4,
    });
    if (next) {
      expect(next.messagesToSummarize[0]).toBe(messages[first.cutoff]);
    }
  });

  it("模型视图包含摘要 SystemMessage 与最近消息", () => {
    const messages = [new HumanMessage("旧消息"), new AIMessage("旧回答"), new HumanMessage("新消息")];
    const view = buildModelView(messages, "旧消息摘要", 2);
    expect(view[0]).toBeInstanceOf(SystemMessage);
    expect(String(view[0]!.content)).toContain("旧消息摘要");
    expect(view.slice(1).map((m) => String(m.content))).toEqual(["新消息"]);
  });

  it("强制压缩保留最近消息，历史太短时不动", () => {
    const messages = Array.from({ length: 10 }, (_, i) => historyPair(i)).flat();
    const plan = planForcedCompaction(messages, 0, 6);
    expect(plan).not.toBeNull();
    expect(messages[plan!.cutoff]).toBeInstanceOf(HumanMessage);
    expect(messages.length - plan!.cutoff).toBeGreaterThanOrEqual(6);
    expect(planForcedCompaction([new HumanMessage("一"), new AIMessage("二")], 0)).toBeNull();
  });

  it("mock 模型能产出摘要文本", async () => {
    const model = createMockChatModel({ ...loadConfig(), provider: "mock" });
    const summary = await summarizeMessages(
      model,
      undefined,
      [new HumanMessage("用户想把项目整理成周报"), new AIMessage("好的，我来整理")],
    );
    expect(summary.length).toBeGreaterThan(0);
    expect(summary).toContain("[mock]");
  });

  it("图运行后把摘要写回状态，原消息仍保留", async () => {
    const model = createMockChatModel({ ...loadConfig(), provider: "mock" });
    const graph = buildGraph(model, undefined, {
      getContextWindow: () => 200,
      compactRatio: 0.4,
    });
    const seeded = Array.from({ length: 10 }, (_, i) => historyPair(i)).flat();
    const config = { configurable: { thread_id: "compact-test" } };
    await graph.updateState(config, {
      messages: seeded,
      context: { workspace: "/tmp" },
      summary: undefined,
      summaryCount: 0,
    });

    const stream = await graph.stream(
      { messages: [new HumanMessage("继续")] },
      { configurable: { thread_id: "compact-test" } },
    );
    for await (const _ of stream) {
      // 消费完整轮次
    }

    const state = await graph.getState(config);
    expect(state.values.summary).toBeTruthy();
    expect(state.values.summaryCount).toBeGreaterThan(0);
    // 原消息不被删除，前端仍可回看完整历史；新增用户消息 + 助手回复。
    expect(state.values.messages.length).toBe(seeded.length + 2);
  });

  it("runtime.compactContext 可手动压缩并计入上下文统计", async () => {
    const rt = new AgentRuntime(
      { ...loadConfig(), provider: "mock", model: "mock-default" },
      { dbPath: ":memory:" },
    );
    try {
      const session = rt.createSession();
      for (let i = 0; i < 6; i++) {
        await rt.invoke(session.id, `第 ${i} 轮`, () => undefined);
      }
      const result = await rt.compactContext(session.id);
      expect(result.summarized).toBeGreaterThan(0);
      expect(result.remaining).toBeGreaterThanOrEqual(6);
      expect(result.summary).toContain("[mock]");

      const stats = await rt.contextStats(session.id);
      const system = stats.categories.find((c) => c.key === "system");
      expect(system?.tokens).toBeGreaterThan(0);

      // 压缩记录按事件时间落位：压缩完成时在消息末尾，之后的新消息排在其后。
      const items = await rt.messages(session.id);
      const compactIndex = items.findIndex((item) => item.role === "system");
      expect(compactIndex).toBe(items.length - 1);
      expect(items[compactIndex]?.content).toContain(`${result.summarized} 条历史消息并入摘要`);

      // 没有更多历史可压缩时返回 0，不报错。
      const again = await rt.compactContext(session.id);
      expect(again.summarized).toBe(0);
      expect(again.remaining).toBeLessThanOrEqual(result.remaining + 1);

      await rt.invoke(session.id, "压缩后的新消息", () => undefined);
      const after = await rt.messages(session.id);
      const sysIndex = after.findIndex((item) => item.role === "system");
      const newUserIndex = after.findIndex((item) => item.role === "user" && item.content === "压缩后的新消息");
      expect(sysIndex).toBeGreaterThan(-1);
      expect(sysIndex).toBeLessThan(newUserIndex);
    } finally {
      rt.close();
    }
  });
});
