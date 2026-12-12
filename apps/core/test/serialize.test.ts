import { describe, expect, it } from "bun:test";
import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { serializeMessage } from "../src/server/serialize";

describe("消息序列化", () => {
  it("tool 消息带 toolCallId，assistant 的 tool_calls 转成 argsText", () => {
    const tool = new ToolMessage({ content: "执行失败: 越界", tool_call_id: "call_1" });
    expect(serializeMessage(tool)).toEqual({
      role: "tool",
      content: "执行失败: 越界",
      toolCallId: "call_1",
    });

    const ai = new AIMessage({
      content: "我来处理",
      tool_calls: [{ id: "call_1", name: "write_memo", args: { filename: "a.md" } }],
    });
    const item = serializeMessage(ai);
    expect(item.role).toBe("assistant");
    expect(item.content).toBe("我来处理");
    expect(item.toolCalls?.[0]).toEqual({
      id: "call_1",
      name: "write_memo",
      argsText: JSON.stringify({ filename: "a.md" }),
    });

    expect(serializeMessage(new HumanMessage("你好"))).toEqual({ role: "user", content: "你好" });

    // 消息时间从 additional_kwargs.ts 读出（用户消息与 agent 最终答复会带）
    const stamped = new HumanMessage({
      content: "带时间",
      additional_kwargs: { ts: "2026-12-12T10:00:00.000Z" },
    });
    expect(serializeMessage(stamped).ts).toBe("2026-12-12T10:00:00.000Z");
  });
});
