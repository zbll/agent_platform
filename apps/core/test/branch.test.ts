import { describe, expect, it } from "bun:test";
import { AgentRuntime } from "../src/server/runtime";
import { loadConfig } from "../src/config";

function runtime() {
  return new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
}

describe("会话分支与上下文截断", () => {
  it("fork 复制消息前缀且不改源会话", async () => {
    const rt = runtime();
    try {
      const source = rt.createSession("/tmp/ws");
      await rt.invoke(source.id, "你好", () => {});
      expect((await rt.messages(source.id)).map((m) => m.role)).toEqual(["user", "assistant"]);

      const fork = await rt.forkSession(source.id, 1);
      expect(fork.id).not.toBe(source.id);
      expect(fork.workspace).toBe("/tmp/ws");
      expect(fork.title).toContain("分支");

      const forked = await rt.messages(fork.id);
      expect(forked).toHaveLength(1);
      expect(forked[0]!.content).toBe("你好");

      // 源会话不受影响
      expect(await rt.messages(source.id)).toHaveLength(2);
      expect(rt.listSessions()).toHaveLength(2);
    } finally {
      rt.close();
    }
  });

  it("truncate 移除后续消息，之后可以继续对话", async () => {
    const rt = runtime();
    try {
      const s = rt.createSession();
      await rt.invoke(s.id, "你好", () => {});

      await rt.truncateSession(s.id, 1);
      const after = await rt.messages(s.id);
      expect(after.map((m) => m.role)).toEqual(["user"]);

      await rt.invoke(s.id, "继续", () => {});
      expect((await rt.messages(s.id)).map((m) => m.role)).toEqual(["user", "user", "assistant"]);
    } finally {
      rt.close();
    }
  });

  it("truncate 到 0 清空全部上下文", async () => {
    const rt = runtime();
    try {
      const s = rt.createSession();
      await rt.invoke(s.id, "你好", () => {});
      await rt.truncateSession(s.id, 0);
      expect(await rt.messages(s.id)).toHaveLength(0);
    } finally {
      rt.close();
    }
  });
});
