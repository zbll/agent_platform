import { describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentRuntime } from "../src/server/runtime";
import { loadConfig, readConfigFile, readProfiles } from "../src/config";

describe("多套 provider 配置档", () => {
  it("保存多档、切换激活，落盘后可读回", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ap-prof-"));
    const cfgPath = join(dir, "config.toml");
    try {
      const rt = new AgentRuntime({ ...loadConfig(), provider: "mock", model: "mock-default" }, { dbPath: ":memory:" });
      const info = rt.applyProfiles(
        {
          profiles: [
            { name: "a", provider: "mock", model: "mock-a" },
            { name: "b", provider: "mock", model: "mock-b" },
          ],
          active: "b",
        },
        { configPath: cfgPath },
      );
      expect(info.activeName).toBe("b");
      expect(info.model).toBe("mock-b");
      expect(info.profiles?.length).toBe(2);

      // 切回 a
      const info2 = rt.activateProfile("a", { configPath: cfgPath });
      expect(info2.activeName).toBe("a");
      expect(info2.model).toBe("mock-a");

      // 落盘后可读回
      const parsed = readProfiles(readConfigFile(cfgPath));
      expect(parsed.profiles.map((p) => p.name).sort()).toEqual(["a", "b"]);
      expect(parsed.active).toBe("a");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("激活不存在的配置档抛错", () => {
    const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
    expect(() => rt.activateProfile("nope")).toThrow();
  });

  it("旧配置（仅 [model]）迁移为 default 档", () => {
    const parsed = readProfiles({
      model: { provider: "openai-compatible", model: "deepseek-chat", base_url: "https://api.deepseek.com" },
    });
    expect(parsed.profiles).toEqual([
      { name: "default", provider: "openai-compatible", model: "deepseek-chat", baseUrl: "https://api.deepseek.com", apiKeyEnvName: undefined },
    ]);
  });
});
