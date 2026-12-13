import { describe, expect, it } from "bun:test";
import { zRequest } from "@agent-platform/shared";

describe("WS 协议校验", () => {
  it("合法请求通过", () => {
    const ok = zRequest.safeParse({
      id: 1,
      method: "run.invoke",
      params: { sessionId: "s1", content: "你好" },
    });
    expect(ok.success).toBe(true);
  });

  it("缺字段被拒绝", () => {
    const bad = zRequest.safeParse({ id: 1, method: "run.invoke", params: { sessionId: "s1" } });
    expect(bad.success).toBe(false);
  });

  it("未知 method 被拒绝", () => {
    const bad = zRequest.safeParse({ id: 1, method: "foo.bar", params: {} });
    expect(bad.success).toBe(false);
  });

  it("resume 需要合法审批决策", () => {
    const ok = zRequest.safeParse({
      id: 2,
      method: "run.resume",
      params: { sessionId: "s1", decision: { kind: "tool_approval", allows: ["a", "b"] } },
    });
    expect(ok.success).toBe(true);
  });

  it("resume 接受 ask_user 回答，拒绝缺 kind 的决策", () => {
    const ask = zRequest.safeParse({
      id: 3,
      method: "run.resume",
      params: { sessionId: "s1", decision: { kind: "ask_user", answer: "周报" } },
    });
    expect(ask.success).toBe(true);
    const bad = zRequest.safeParse({
      id: 4,
      method: "run.resume",
      params: { sessionId: "s1", decision: { allows: ["a"] } },
    });
    expect(bad.success).toBe(false);
  });

  it("config.get / config.check 通过", () => {
    expect(zRequest.safeParse({ id: 3, method: "config.get", params: {} }).success).toBe(true);
    expect(zRequest.safeParse({ id: 4, method: "config.check", params: {} }).success).toBe(true);
  });

  it("session.update 改名/置顶合法，空标题被拒", () => {
    const ok = zRequest.safeParse({
      id: 11,
      method: "session.update",
      params: { sessionId: "s1", title: "新标题", pinned: true },
    });
    expect(ok.success).toBe(true);
    // 只带 sessionId 也合法（无操作）
    expect(zRequest.safeParse({ id: 12, method: "session.update", params: { sessionId: "s1" } }).success).toBe(true);
    // 空标题不合法
    const empty = zRequest.safeParse({
      id: 13,
      method: "session.update",
      params: { sessionId: "s1", title: "" },
    });
    expect(empty.success).toBe(false);
  });

  it("session.delete 合法，缺 sessionId 被拒", () => {
    expect(zRequest.safeParse({ id: 14, method: "session.delete", params: { sessionId: "s1" } }).success).toBe(true);
    expect(zRequest.safeParse({ id: 15, method: "session.delete", params: {} }).success).toBe(false);
  });

  it("models.list 合法，缺 provider 被拒", () => {
    expect(
      zRequest.safeParse({ id: 16, method: "models.list", params: { provider: "openai-compatible" } }).success,
    ).toBe(true);
    // 可带明文 key 校验尚未保存的输入
    expect(
      zRequest.safeParse({
        id: 161,
        method: "models.list",
        params: { provider: "openai-compatible", apiKey: "sk-test" },
      }).success,
    ).toBe(true);
    expect(zRequest.safeParse({ id: 17, method: "models.list", params: {} }).success).toBe(false);
  });

  it("context.get 需要 sessionId", () => {
    expect(
      zRequest.safeParse({ id: 18, method: "context.get", params: { sessionId: "s1" } }).success,
    ).toBe(true);
    expect(zRequest.safeParse({ id: 19, method: "context.get", params: {} }).success).toBe(false);
  });

  it("session.compact 需要 sessionId", () => {
    expect(
      zRequest.safeParse({ id: 20, method: "session.compact", params: { sessionId: "s1" } }).success,
    ).toBe(true);
    expect(zRequest.safeParse({ id: 21, method: "session.compact", params: {} }).success).toBe(false);
  });

  it("session.pending 需要 sessionId", () => {
    expect(
      zRequest.safeParse({ id: 181, method: "session.pending", params: { sessionId: "s1" } }).success,
    ).toBe(true);
    expect(zRequest.safeParse({ id: 182, method: "session.pending", params: {} }).success).toBe(false);
  });

  it("config.activate / config.saveProfiles 校验", () => {
    expect(zRequest.safeParse({ id: 18, method: "config.activate", params: { name: "a" } }).success).toBe(true);
    expect(zRequest.safeParse({ id: 19, method: "config.activate", params: {} }).success).toBe(false);
    expect(
      zRequest.safeParse({
        id: 20,
        method: "config.saveProfiles",
        params: { profiles: [{ name: "a", provider: "mock", model: "m" }], active: "a" },
      }).success,
    ).toBe(true);
    // 空配置档列表不合法
    expect(
      zRequest.safeParse({ id: 21, method: "config.saveProfiles", params: { profiles: [], active: "a" } }).success,
    ).toBe(false);
  });

  it("mcp.set 支持 enabled=false；saveProfiles 支持 keys", () => {
    expect(
      zRequest.safeParse({ id: 22, method: "mcp.set", params: { servers: { echo: { command: "bun", enabled: false } } } })
        .success,
    ).toBe(true);
    expect(
      zRequest.safeParse({
        id: 23,
        method: "config.saveProfiles",
        params: { profiles: [{ name: "a", provider: "mock", model: "m" }], active: "a", keys: { a: "sk-x" } },
      }).success,
    ).toBe(true);
  });

  it("mcp.list 通过", () => {
    expect(zRequest.safeParse({ id: 8, method: "mcp.list", params: {} }).success).toBe(true);
  });

  it("mcp.set 合法 / 缺 command 被拒", () => {
    const ok = zRequest.safeParse({
      id: 9,
      method: "mcp.set",
      params: { servers: { demo: { type: "stdio", command: "bun", args: ["server.mjs"] } } },
    });
    expect(ok.success).toBe(true);
    const bad = zRequest.safeParse({
      id: 10,
      method: "mcp.set",
      params: { servers: { echo: { args: [] } } },
    });
    expect(bad.success).toBe(false);
  });

  it("mcp.set 支持 http/sse，远端缺 url 被拒", () => {
    for (const type of ["http", "sse"] as const) {
      expect(
        zRequest.safeParse({
          id: 11,
          method: "mcp.set",
          params: {
            servers: { remote: { type, url: "https://example.com/mcp", headers: { "X-A": "1" } } },
          },
        }).success,
      ).toBe(true);
    }
    expect(
      zRequest.safeParse({
        id: 12,
        method: "mcp.set",
        params: { servers: { remote: { type: "http" } } },
      }).success,
    ).toBe(false);
  });

  it("config.getSearch / config.saveSearch 通过；非法 provider 被拒", () => {
    expect(zRequest.safeParse({ id: 11, method: "config.getSearch" }).success).toBe(true);
    expect(
      zRequest.safeParse({
        id: 12,
        method: "config.saveSearch",
        params: { provider: "tavily", apiKey: "tvly-x" },
      }).success,
    ).toBe(true);
    expect(
      zRequest.safeParse({ id: 13, method: "config.saveSearch", params: { provider: "google" } }).success,
    ).toBe(false);
  });
});