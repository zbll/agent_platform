import { describe, expect, it } from "bun:test";
import { exists, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PendingAction, ServerEvent } from "@agent-platform/shared";

import { AgentRuntime } from "../src/server/runtime";
import { loadConfig } from "../src/config";

describe("ReAct 图审批闭环（mock 模型）", () => {
  it("挂起 → 批准 → 工具写入工作区文件", async () => {
    const wsDir = await mkdtemp(join(tmpdir(), "agent-platform-test-"));
    try {
      const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
      const session = rt.createSession(wsDir);

      // 第一轮：mock 模型对「记录」回复产生 write_memo 工具调用 → 挂起等审批
      const events: ServerEvent[] = [];
      const outcome = await rt.invoke(session.id, "帮我记录一下", (ev) => events.push(ev));
      expect(outcome.finished).toBe(false); // 未完成：等待审批

      const interrupt = events.find((e) => e.kind === "interrupt");
      expect(interrupt).toBeDefined();
      const action = (interrupt as Extract<ServerEvent, { kind: "interrupt" }>).action;
      expect(action.kind).toBe("tool_approval");
      if (action.kind !== "tool_approval") throw new Error("预期 tool_approval");
      const callId = action.calls[0]!.id;
      expect(action.calls[0]!.name).toBe("write_memo");
      expect(action.calls[0]!.risk).toBe("medium");

      // 第二轮：批准该调用
      const events2: ServerEvent[] = [];
      const outcome2 = await rt.resume(
        session.id,
        { allows: [callId] },
        (ev) => events2.push(ev),
      );
      expect(outcome2.finished).toBe(true); // 工具执行后 agent 完成本轮
      expect(await exists(join(wsDir, "note.md"))).toBe(true);
      expect(events2.some((e) => e.kind === "done")).toBe(true);

      // 会话里能看到工具结果
      const msgs = await rt.messages(session.id);
      expect(msgs.some((m) => m.role === "tool")).toBe(true);
    } finally {
      await rm(wsDir, { recursive: true, force: true });
    }
  });

  it("挂起 → 全部拒绝 → 不执行工具，agent 收到拒绝并收尾", async () => {
    const wsDir = await mkdtemp(join(tmpdir(), "agent-platform-test-"));
    try {
      const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
      const session = rt.createSession(wsDir);

      const events: ServerEvent[] = [];
      const outcome = await rt.invoke(session.id, "帮我记录一下", (ev) => events.push(ev));
      expect(outcome.finished).toBe(false);

      const interrupt = events.find((e) => e.kind === "interrupt") as
        | Extract<ServerEvent, { kind: "interrupt" }>
        | undefined;
      const action = interrupt?.action as PendingAction;
      expect(action.kind).toBe("tool_approval");

      const events2: ServerEvent[] = [];
      const outcome2 = await rt.resume(session.id, { allows: [] }, (ev) => events2.push(ev));
      expect(outcome2.finished).toBe(true);
      expect(await exists(join(wsDir, "note.md"))).toBe(false); // 未写入

      // agent 收到「已拒绝」的 ToolMessage 后，最终答复不再要求调用工具
      const msgs = await rt.messages(session.id);
      expect(msgs.some((m) => m.role === "tool" && m.content.includes("拒绝"))).toBe(true);
      const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant");
      expect(lastAssistant).toBeDefined();
      expect(lastAssistant!.toolCalls ?? []).toHaveLength(0);
    } finally {
      await rm(wsDir, { recursive: true, force: true });
    }
  });
});