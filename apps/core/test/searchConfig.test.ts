import { describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, readConfigFile } from "../src/config";
import { getSearchSettings } from "../src/search/settings";
import { AgentRuntime } from "../src/server/runtime";

describe("搜索配置", () => {
  it("保存 Tavily key：加密落盘、内存生效、不回传明文", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ap-search-"));
    const cfgPath = join(dir, "config.toml");
    try {
      const rt = new AgentRuntime(
        { ...loadConfig(), provider: "mock" },
        { dbPath: ":memory:", configPath: cfgPath },
      );
      expect(rt.searchInfo()).toEqual({ provider: "bing", keySet: false });

      const info = rt.saveSearch({ provider: "tavily", apiKey: "tvly-secret" });
      expect(info).toEqual({ provider: "tavily", keySet: true });
      expect(getSearchSettings()).toEqual({ provider: "tavily", apiKey: "tvly-secret" });

      const file = readConfigFile(cfgPath);
      expect(file.search?.provider).toBe("tavily");
      expect(file.search?.api_key_enc).toBeDefined();
      expect(file.search?.api_key_enc).not.toContain("tvly-secret");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("重启后从 [search] 密文恢复 key；无 key 的 Tavily 被拒", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ap-search-"));
    const cfgPath = join(dir, "config.toml");
    try {
      const rt1 = new AgentRuntime(
        { ...loadConfig(), provider: "mock" },
        { dbPath: ":memory:", configPath: cfgPath },
      );
      rt1.saveSearch({ provider: "tavily", apiKey: "tvly-secret" });

      const file = readConfigFile(cfgPath);
      const rt2 = new AgentRuntime(
        { ...loadConfig(), provider: "mock" },
        { dbPath: ":memory:", configPath: cfgPath, search: file.search },
      );
      expect(rt2.searchInfo()).toEqual({ provider: "tavily", keySet: true });
      expect(getSearchSettings().apiKey).toBe("tvly-secret");

      const rt3 = new AgentRuntime(
        { ...loadConfig(), provider: "mock" },
        { dbPath: ":memory:", configPath: join(dir, "empty.toml") },
      );
      expect(() => rt3.saveSearch({ provider: "tavily" })).toThrow("Tavily 需要 API key");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
