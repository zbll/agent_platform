import { describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentRuntime } from "../src/server/runtime";
import { loadConfig } from "../src/config";

/** bun:sqlite checkpointer 的核心价值：checkpoint 落盘后跨实例/进程恢复会话。 */
describe("checkpoint 持久化", () => {
  it(
    "重启（新实例）后仍能恢复会话并完成审批",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "ap-ckpt-"));
      const dbPath = join(dir, "agent.db");
      try {
        // 第一个实例：建会话并跑到「等待审批」挂起
        const rt1 = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath });
        const session = rt1.createSession(dir);
        const events1: unknown[] = [];
        const outcome = await rt1.invoke(session.id, "帮我记录一下", (e) => events1.push(e));
        expect(outcome.finished).toBe(false); // 已挂起待审批
        rt1.close();

        // 第二个实例（模拟重启）打开同一 db 文件
        const rt2 = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath });
        try {
          // 会话清单恢复；挂起的审批仍能继续（approve 节点后的写入不落快照，
          // 但 agent 节点已把 pendingCalls 写入 checkpoint，resume 机制完整）。
          expect(rt2.listSessions().length).toBe(1);

          // 从挂起点继续：拒绝该调用
          const events2: unknown[] = [];
          const resumed = await rt2.resume(
            session.id,
            { kind: "tool_approval", allows: [] },
            (e) => events2.push(e),
          );
          expect(resumed.finished).toBe(true);
          const msgs = await rt2.messages(session.id);
          expect(msgs.some((m) => m.role === "tool" && m.content.includes("拒绝"))).toBe(true);
        } finally {
          rt2.close();
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    30_000,
  );
});