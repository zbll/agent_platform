import { describe, expect, test } from "bun:test";
import {
  agentReducer,
  initialAgentState,
  type AgentAction,
} from "@/hooks/useAgent";

const SID = "session-1";

function run(actions: AgentAction[]) {
  return actions.reduce(agentReducer, initialAgentState);
}

function start(id: string, name = "file_list"): AgentAction {
  return { type: "tool", sessionId: SID, entry: { kind: "start", id, name, summary: "{}" } };
}

function end(id: string, name = "file_list"): AgentAction {
  return {
    type: "tool",
    sessionId: SID,
    entry: { kind: "end", id, name, summary: "ok", ok: true },
  };
}

describe("agentReducer 实时时间线", () => {
  test("多轮输出与工具批次按发生顺序交错", () => {
    const state = run([
      { type: "active", activeId: SID, messages: [] },
      // 第一轮：agent 文本 → 工具批次 1
      { type: "token", sessionId: SID, text: "第一轮说明" },
      { type: "flush", sessionId: SID },
      start("c1"),
      end("c1"),
      // agent 节点完成 / 下一轮开始
      { type: "toolBatchBreak", sessionId: SID },
      // 第二轮：agent 文本 → 工具批次 2
      { type: "token", sessionId: SID, text: "第二轮说明" },
      { type: "flush", sessionId: SID },
      start("c2"),
      end("c2"),
      { type: "toolBatchBreak", sessionId: SID },
      // 最终流式回答
      { type: "token", sessionId: SID, text: "最终回答" },
    ]);

    const r = state.runs[SID]!;
    expect(r.liveItems.map((i) => i.kind)).toEqual([
      "message",
      "toolBatch",
      "message",
      "toolBatch",
    ]);
    expect(r.liveItems[0]).toMatchObject({ message: { content: "第一轮说明" } });
    expect(r.liveItems[1]).toMatchObject({ batch: 1 });
    expect(r.liveItems[2]).toMatchObject({ message: { content: "第二轮说明" } });
    expect(r.liveItems[3]).toMatchObject({ batch: 2 });
    expect(r.tools.map((e) => e.batch)).toEqual([1, 1, 2, 2]);
    expect(r.liveText).toBe("最终回答");
  });

  test("同一批次的多个工具调用共用一个批次号", () => {
    const state = run([
      { type: "active", activeId: SID, messages: [] },
      start("c1"),
      start("c2", "file_read"),
    ]);

    const r = state.runs[SID]!;
    expect(r.liveItems).toHaveLength(1);
    expect(r.liveItems[0]).toMatchObject({ kind: "toolBatch", batch: 1 });
    expect(r.tools.map((e) => e.batch)).toEqual([1, 1]);
  });

  test("工具执行期间的迟到 approve 状态不会覆盖执行阶段", () => {
    const state = run([
      { type: "active", activeId: SID, messages: [] },
      start("c1"),
      { type: "phase", sessionId: SID, phase: "execute_tools" },
      // 流式更新可能晚于工具事件到达，不能把阶段改回"等待审批"。
      { type: "phase", sessionId: SID, phase: "approve" },
    ]);

    expect(state.runs[SID]!.phase).toBe("execute_tools");
  });
});
