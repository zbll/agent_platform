import { describe, expect, test } from "bun:test";
import type { UiMessage } from "@/hooks/useAgent";
import { buildTimeline } from "@/lib/timeline";

function msg(overrides: Partial<UiMessage> & Pick<UiMessage, "role">): UiMessage {
  return { id: "msg-1", ts: "", content: "", ...overrides };
}

function call(id: string, name = "web_fetch"): NonNullable<UiMessage["toolCalls"]>[number] {
  return { id, name, argsText: "{}" };
}

describe("buildTimeline", () => {
  test("单个工具调用与其结果合并为一张卡片", () => {
    const timeline = buildTimeline([
      msg({ id: "a1", role: "assistant", toolCalls: [call("c1")] }),
      msg({ id: "t1", role: "tool", toolCallId: "c1", content: "ok" }),
    ]);

    expect(timeline).toHaveLength(1);
    expect(timeline[0]).toMatchObject({ type: "tool", call: { id: "c1" } });
    if (timeline[0]?.type === "tool") {
      expect(timeline[0].result?.content).toBe("ok");
    }
  });

  test("连续工具调用折叠为一个工具组", () => {
    const timeline = buildTimeline([
      msg({ id: "a1", role: "assistant", toolCalls: [call("c1"), call("c2", "file_read")] }),
      msg({ id: "t1", role: "tool", toolCallId: "c1", content: "one" }),
      msg({ id: "t2", role: "tool", toolCallId: "c2", content: "two" }),
    ]);

    expect(timeline).toHaveLength(1);
    const item = timeline[0]!;
    expect(item.type).toBe("tool-group");
    if (item.type === "tool-group") {
      expect(item.calls.map((c) => c.call.id)).toEqual(["c1", "c2"]);
      expect(item.calls.map((c) => c.result?.content)).toEqual(["one", "two"]);
    }
  });

  test("带正文的 assistant 消息先展示正文再挂工具", () => {
    const timeline = buildTimeline([
      msg({ id: "u1", role: "user", content: "帮我看看" }),
      msg({ id: "a1", role: "assistant", content: "好的", toolCalls: [call("c1")] }),
      msg({ id: "t1", role: "tool", toolCallId: "c1", content: "ok" }),
    ]);

    expect(timeline.map((i) => i.type)).toEqual(["message", "message", "tool"]);
    expect(timeline[1]).toMatchObject({ type: "message", message: { content: "好的" } });
  });

  test("工具结果不会单独渲染成消息", () => {
    const timeline = buildTimeline([
      msg({ id: "a1", role: "assistant", toolCalls: [call("c1")] }),
      msg({ id: "t1", role: "tool", toolCallId: "c1", content: "ok" }),
      msg({ id: "u2", role: "user", content: "继续" }),
    ]);

    expect(timeline.map((i) => i.type)).toEqual(["tool", "message"]);
  });

  test("中间插入正文会切成两个工具组", () => {
    const timeline = buildTimeline([
      msg({ id: "a1", role: "assistant", toolCalls: [call("c1")] }),
      msg({ id: "t1", role: "tool", toolCallId: "c1", content: "one" }),
      msg({ id: "a2", role: "assistant", content: "中间说明", toolCalls: [call("c2")] }),
      msg({ id: "t2", role: "tool", toolCallId: "c2", content: "two" }),
    ]);

    expect(timeline.map((i) => i.type)).toEqual(["tool", "message", "tool"]);
  });

  test("不同轮的空正文工具调用不会合并成一组", () => {
    const timeline = buildTimeline([
      msg({ id: "a1", role: "assistant", toolCalls: [call("c1")] }),
      msg({ id: "t1", role: "tool", toolCallId: "c1", content: "one" }),
      // 第二轮 agent 只发工具调用、没有正文，仍应单独成组。
      msg({ id: "a2", role: "assistant", toolCalls: [call("c2", "file_read")] }),
      msg({ id: "t2", role: "tool", toolCallId: "c2", content: "two" }),
    ]);

    expect(timeline.map((i) => i.type)).toEqual(["tool", "tool"]);
    expect(timeline[0]).toMatchObject({ type: "tool", call: { id: "c1" } });
    expect(timeline[1]).toMatchObject({ type: "tool", call: { id: "c2" } });
  });

  test("找不到对应调用的孤儿工具结果按普通消息展示", () => {
    const timeline = buildTimeline([
      msg({ id: "t1", role: "tool", toolCallId: "missing", content: "orphan" }),
    ]);

    expect(timeline).toHaveLength(1);
    expect(timeline[0]).toMatchObject({ type: "message", message: { content: "orphan" } });
  });

  test("全部调用被实时日志接管时，空白 assistant 消息不渲染", () => {
    const timeline = buildTimeline(
      [msg({ id: "a1", role: "assistant", toolCalls: [call("c1")] })],
      new Set(["c1"]),
    );

    expect(timeline).toEqual([]);
  });

  test("隐藏仍在实时日志中的调用，避免历史出现重复卡片", () => {
    const timeline = buildTimeline(
      [
        msg({ id: "a1", role: "assistant", toolCalls: [call("c1"), call("c2", "file_read")] }),
        msg({ id: "t1", role: "tool", toolCallId: "c1", content: "one" }),
      ],
      new Set(["c2"]),
    );

    expect(timeline).toHaveLength(1);
    expect(timeline[0]).toMatchObject({ type: "tool", call: { id: "c1" } });
  });

  test("空会话返回空时间线", () => {
    expect(buildTimeline([])).toEqual([]);
  });
});
