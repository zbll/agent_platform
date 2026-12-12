import { describe, expect, it } from "bun:test";
import { listAvailableModels } from "../src/providers/models";

describe("模型列表获取", () => {
  it("mock 返回固定模型", async () => {
    const r = await listAvailableModels({ provider: "mock" });
    expect(r.models).toContain("mock-default");
    expect(r.error).toBeUndefined();
  });

  it("openai-compatible 缺 baseUrl 返回错误而不抛", async () => {
    const r = await listAvailableModels({ provider: "openai-compatible" });
    expect(r.models).toEqual([]);
    expect(r.error).toBeTruthy();
  });
});
