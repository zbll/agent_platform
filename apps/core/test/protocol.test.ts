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
      params: { sessionId: "s1", action: "approve", decision: { allows: ["a", "b"] } },
    });
    expect(ok.success).toBe(true);
  });
});