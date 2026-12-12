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

  it("openai-compatible 提取 provider 返回的上下文窗口", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          data: [
            { id: "model-a", context_window: 1_048_576 },
            { id: "model-b", context_length: "200000" },
            { id: "model-c" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;
    try {
      const r = await listAvailableModels({ provider: "openai-compatible", baseUrl: "https://x.test" });
      expect(r.models).toEqual(["model-a", "model-b", "model-c"]);
      expect(r.contextWindows).toEqual({ "model-a": 1_048_576, "model-b": 200_000 });
    } finally {
      globalThis.fetch = original;
    }
  });
});
