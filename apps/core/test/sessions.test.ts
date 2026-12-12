import { describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { AgentRuntime } from "../src/server/runtime";
import { loadConfig } from "../src/config";
import { SessionStore } from "../src/store/sessions";

describe("会话元数据更新（重命名 / 置顶）", () => {
  it("updateSession 改名并置顶；列表置顶优先", () => {
    const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
    const a = rt.createSession();
    const b = rt.createSession();

    const renamed = rt.updateSession(a.id, { title: "我的会话" });
    expect(renamed.title).toBe("我的会话");
    expect(rt.updateSession(b.id, { pinned: true }).pinned).toBe(true);

    const list = rt.listSessions();
    expect(list[0]!.id).toBe(b.id); // 置顶在最前
    expect(list.find((s) => s.id === a.id)?.title).toBe("我的会话");

    // 取消置顶后全部回到非置顶
    rt.updateSession(b.id, { pinned: false });
    expect(rt.listSessions().every((s) => !s.pinned)).toBe(true);
  });

  it("不存在的会话更新抛错", () => {
    const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
    expect(() => rt.updateSession("nope", { title: "x" })).toThrow();
  });

  it("deleteSession 删除后列表不含、再操作抛错", () => {
    const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
    const s = rt.createSession();
    expect(rt.listSessions().length).toBe(1);

    rt.deleteSession(s.id);
    expect(rt.listSessions().length).toBe(0);
    expect(() => rt.updateSession(s.id, { title: "x" })).toThrow();
    expect(() => rt.deleteSession(s.id)).toThrow();
  });
});

describe("会话索引存储迁移", () => {
  it("旧库缺 pinned 列时自动补列", () => {
    const db = new Database(":memory:");
    // 模拟旧版本表结构（无 pinned 列）
    db.exec(
      `CREATE TABLE sessions (
         id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace TEXT,
         created_at TEXT NOT NULL, last_active_at TEXT NOT NULL
       )`,
    );
    db.query(
      `INSERT INTO sessions VALUES ('x', '旧会话', NULL, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
    ).run();

    const store = new SessionStore(db); // 构造时应补出 pinned 列
    const m = store.get("x");
    expect(m?.title).toBe("旧会话");
    expect(m?.pinned).toBe(false);
    db.close();
  });
});
