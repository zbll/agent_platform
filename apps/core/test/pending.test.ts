import { describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { AgentRuntime } from "../src/server/runtime";

function runtime() {
  return new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
}

describe("挂起审批的查询与恢复", () => {
  it("审批挂起可从 checkpoint 取回，重启后仍可恢复", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-pending-"));
    const dbPath = join(ws, "agent.db");
    const rt = new AgentRuntime(
      { ...loadConfig(), provider: "mock" },
      { dbPath },
    );
    let sessionId = "";
    let callId = "";
    try {
      const session = rt.createSession(ws);
      sessionId = session.id;
      const outcome = await rt.invoke(session.id, "帮我记录一下", () => {});
      expect(outcome.finished).toBe(false);

      const pending = await rt.pendingAction(session.id);
      expect(pending?.kind).toBe("tool_approval");
      if (pending?.kind !== "tool_approval") throw new Error("预期 tool_approval");
      expect(pending.calls[0]?.name).toBe("write_memo");
      callId = pending.calls[0]!.id;

      const listed = await rt.listSessionsWithPending();
      expect(listed.find((s) => s.id === session.id)?.pending).toBe(true);

      // 挂起期间不接受新的输入。
      await expect(rt.invoke(session.id, "再来一次", () => {})).rejects.toThrow(/等待审批/);
    } finally {
      rt.close();
    }

    // 模拟应用重启：同一数据库重新打开运行时，挂起信息仍在。
    const rt2 = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath });
    try {
      const restored = await rt2.pendingAction(sessionId);
      expect(restored?.kind).toBe("tool_approval");
      expect((await rt2.listSessionsWithPending()).find((s) => s.id === sessionId)?.pending).toBe(true);

      await rt2.resume(sessionId, { kind: "tool_approval", allows: [callId] }, () => {});
      expect(await rt2.pendingAction(sessionId)).toBeNull();
      expect(
        (await rt2.listSessionsWithPending()).find((s) => s.id === sessionId)?.pending,
      ).toBeUndefined();
    } finally {
      rt2.close();
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("澄清挂起可识别为 ask_user", async () => {
    const rt = runtime();
    try {
      const session = rt.createSession();
      const outcome = await rt.invoke(session.id, "我想询问一下", () => {});
      expect(outcome.finished).toBe(false);

      const pending = await rt.pendingAction(session.id);
      expect(pending?.kind).toBe("ask_user");

      await rt.resume(session.id, { kind: "ask_user", answer: "周报" }, () => {});
      expect(await rt.pendingAction(session.id)).toBeNull();
    } finally {
      rt.close();
    }
  });
});
