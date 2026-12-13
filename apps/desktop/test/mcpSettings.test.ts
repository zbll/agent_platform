import { describe, expect, it } from "bun:test";
import { headersToText, mcpRowFromInfo, textToHeaders } from "../src/components/settings/types";

describe("MCP 设置", () => {
  it("请求头文本与映射往返", () => {
    const text = headersToText({ Authorization: "Bearer x", "X-Env": "test" });
    expect(text).toBe("Authorization: Bearer x\nX-Env: test");
    expect(textToHeaders(text)).toEqual({ Authorization: "Bearer x", "X-Env": "test" });
    expect(headersToText()).toBe("");
    expect(textToHeaders("  \n ")).toBeUndefined();
  });

  it("请求头格式错误时抛错", () => {
    expect(() => textToHeaders("Authorization Bearer x")).toThrow(/第 1 行格式/);
  });

  it("远端配置回填为 http/sse 行", () => {
    const row = mcpRowFromInfo({
      name: "remote",
      status: "connected",
      tools: 2,
      config: { type: "sse", url: "https://example.com/sse", headers: { "X-A": "1" } },
    });
    expect(row).toMatchObject({
      key: "remote",
      type: "sse",
      url: "https://example.com/sse",
      headers: "X-A: 1",
      enabled: true,
    });
  });
});
