import { describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, readConfigFile, writeConfigFile } from "../src/config";
import { AgentRuntime } from "../src/server/runtime";

describe("配置文件", () => {
  it("write/read 往返，key 不落盘", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ap-cfg-"));
    const p = join(dir, "config.toml");
    try {
      writeConfigFile(
        { provider: "openai-compatible", model: "deepseek-chat", baseUrl: "https://api.deepseek.com", apiKeyEnvName: "DS_KEY" },
        p,
      );
      const m = readConfigFile(p).model;
      expect(m?.provider).toBe("openai-compatible");
      expect(m?.model).toBe("deepseek-chat");
      expect(m?.base_url).toBe("https://api.deepseek.com");
      expect(m?.api_key_env).toBe("DS_KEY");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("解析 [mcp.servers] 段", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ap-cfg-"));
    const p = join(dir, "config.toml");
    try {
      const { writeFile } = await import("node:fs/promises");
      await writeFile(
        p,
        '[model]\nprovider = "mock"\n\n[mcp.servers.echo]\ntype = "stdio"\ncommand = "bun"\nargs = ["run", "x.mjs"]\n',
        "utf8",
      );
      const m = readConfigFile(p);
      expect(m.model?.provider).toBe("mock");
      expect(m.mcp?.servers?.echo?.command).toBe("bun");
      expect(m.mcp?.servers?.echo?.args).toEqual(["run", "x.mjs"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("writeConfigFile 带 [mcp.servers] 往返", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ap-cfg-"));
    const p = join(dir, "config.toml");
    try {
      writeConfigFile(
        { provider: "mock", model: "m" },
        p,
        { servers: { echo: { type: "stdio", command: "bun", args: ["a.mjs"] } } },
      );
      const m = readConfigFile(p);
      expect(m.mcp?.servers?.echo?.command).toBe("bun");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("文件覆盖默认值，env 仍最高优先", () => {
    const file = { model: { provider: "anthropic", model: "claude-x", api_key_env: "AK" } };
    const cfg = loadConfig({}, file);
    expect(cfg.provider).toBe("anthropic");
    expect(cfg.model).toBe("claude-x");
    const envWins = loadConfig({ AGENT_MODEL_PROVIDER: "ollama", AGENT_MODEL_NAME: "qwen2.5" }, file);
    expect(envWins.provider).toBe("ollama");
    expect(envWins.model).toBe("qwen2.5");
  });
});

describe("applyProviderConfig 热切换", () => {
  const tempConfig = async () => {
    const dir = await mkdtemp(join(tmpdir(), "ap-cfg-run-"));
    return { dir, path: join(dir, "config.toml") };
  };

  it("切换后模型与配置立即生效，会话经 checkpointer 保留", async () => {
    const { dir, path } = await tempConfig();
    try {
      const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
      const s = rt.createSession();
      await rt.invoke(s.id, "你好", () => {});
      const info = rt.applyProviderConfig({ provider: "mock", model: "new-model" }, { configPath: path });
      expect(info.model).toBe("new-model");
      expect(rt.cfgOf().model).toBe("new-model");
      const msgs = await rt.messages(s.id);
      expect(msgs.length).toBeGreaterThan(0);
      expect(readConfigFile(path).model?.model).toBe("new-model");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("非法 provider 抛错且不落盘", async () => {
    const { dir, path } = await tempConfig();
    try {
      const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
      expect(() => rt.applyProviderConfig({ provider: "nonsense", model: "x" }, { configPath: path })).toThrow(
        /未知 provider/,
      );
      expect(rt.cfgOf().provider).toBe("mock");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});