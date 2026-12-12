import { describe, expect, test } from "bun:test";
import { buildCopyTexts } from "@/lib/messageText";
import type { UiMessage } from "@/hooks/useAgent";

const msg = (id: string, role: UiMessage["role"], content: string, toolCalls?: UiMessage["toolCalls"]): UiMessage => ({
  id,
  role,
  content,
  ts: "",
  ...(toolCalls ? { toolCalls } : {}),
});

describe("buildCopyTexts", () => {
  test("多轮 agent 输出按换行拼接，只复制文本", () => {
    const messages: UiMessage[] = [
      msg("u1", "user", "帮我看看"),
      msg("a1", "assistant", "第一轮说明", [{ id: "c1", name: "file_list", argsText: "{}" }]),
      msg("t1", "tool", "结果 1"),
      msg("a2", "assistant", "第二轮说明", [{ id: "c2", name: "file_read", argsText: "{}" }]),
      msg("t2", "tool", "结果 2"),
      msg("a3", "assistant", "最终回答"),
    ];

    expect(buildCopyTexts(messages).get("a3")).toBe("第一轮说明\n第二轮说明\n最终回答");
  });

  test("不同用户轮次的输出互不串入", () => {
    const messages: UiMessage[] = [
      msg("u1", "user", "第一问"),
      msg("a1", "assistant", "第一答"),
      msg("u2", "user", "第二问"),
      msg("a2", "assistant", "第二答"),
    ];

    const copy = buildCopyTexts(messages);
    expect(copy.get("a1")).toBe("第一答");
    expect(copy.get("a2")).toBe("第二答");
  });

  test("仍带工具调用的中间消息不作为复制入口", () => {
    const messages: UiMessage[] = [
      msg("u1", "user", "问题"),
      msg("a1", "assistant", "准备调用", [{ id: "c1", name: "file_list", argsText: "{}" }]),
      msg("t1", "tool", "结果"),
      msg("a2", "assistant", "结论"),
    ];

    const copy = buildCopyTexts(messages);
    expect(copy.has("a1")).toBe(false);
    expect(copy.get("a2")).toBe("准备调用\n结论");
  });
});
