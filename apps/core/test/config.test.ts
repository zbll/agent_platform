import { describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, readConfigFile, readProfiles, writeConfigFile } from "../src/config";
import { AgentRuntime } from "../src/server/runtime";

describe("配置文件", () => {
  it("write/read 往返：配置档与密文落盘，[model] 无明文 key", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ap-cfg-"));
    const p = join(dir, "config.toml");
    try {
      writeConfigFile(
        { provider: "openai-compatible", model: "deepseek-chat", baseUrl: "https://api.deepseek.com" },
        p,
        undefined,
        [
          {
            name: "default",
            provider: "openai-compatible",
            model: "deepseek-chat",
            baseUrl: "https://api.deepseek.com",
            encKey: "CIPHER",
          },
        ],
        "default",
      );
      const file = readConfigFile(p);
      expect(file.model?.provider).toBe("openai-compatible");
      expect(file.model?.model).toBe("deepseek-chat");
      expect(file.model?.base_url).toBe("https://api.deepseek.com");
      expect(file.model?.active).toBe("default");
      expect(file.providers?.default?.api_key_enc).toBe("CIPHER");
      // 旧字段不再写入
      expect((file.model as Record<string, unknown>)?.api_key_env).toBeUndefined();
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

  it("writeConfigFile 带 [search] 往返", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ap-cfg-"));
    const p = join(dir, "config.toml");
    try {
      writeConfigFile(
        { provider: "mock", model: "m" },
        p,
        undefined,
        undefined,
        undefined,
        { provider: "tavily", api_key_enc: "CIPHER" },
      );
      const file = readConfigFile(p);
      expect(file.search?.provider).toBe("tavily");
      expect(file.search?.api_key_enc).toBe("CIPHER");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("文件覆盖默认值，env 仍最高优先", () => {
    const file = { model: { provider: "anthropic", model: "claude-x" } };
    const cfg = loadConfig({}, file);
    expect(cfg.provider).toBe("anthropic");
    expect(cfg.model).toBe("claude-x");
    const envWins = loadConfig({ AGENT_MODEL_PROVIDER: "ollama", AGENT_MODEL_NAME: "qwen2.5" }, file);
    expect(envWins.provider).toBe("ollama");
    expect(envWins.model).toBe("qwen2.5");
  });

  it("AGENT_WS_TOKEN 读取并去除首尾空白", () => {
    expect(loadConfig({ AGENT_WS_TOKEN: "  abc  " }).wsToken).toBe("abc");
    expect(loadConfig({}).wsToken).toBeUndefined();
  });

  it("配置档允许空模型名（新增后尚未选模型）", () => {
    const file = {
      model: { active: "new" },
      providers: { new: { provider: "openai-compatible", base_url: "https://example.com" } },
    };
    const { profiles, active } = readProfiles(file);
    expect(profiles).toHaveLength(1);
    expect(profiles[0]).toMatchObject({
      name: "new",
      provider: "openai-compatible",
      model: "",
      baseUrl: "https://example.com",
    });
    expect(active).toBe("new");
  });
});

describe("applyProfiles 热切换", () => {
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
      const info = rt.applyProfiles(
        { profiles: [{ name: "m", provider: "mock", model: "new-model" }], active: "m" },
        { configPath: path },
      );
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
      expect(() =>
        rt.applyProfiles(
          { profiles: [{ name: "bad", provider: "nonsense", model: "x" }], active: "bad" },
          { configPath: path },
        ),
      ).toThrow(/未知 provider/);
      expect(rt.cfgOf().provider).toBe("mock");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("未显式传 configPath 时写回启动时使用的配置文件", async () => {
    const { dir, path } = await tempConfig();
    try {
      const rt = new AgentRuntime(
        { ...loadConfig(), provider: "mock" },
        { dbPath: ":memory:", configPath: path },
      );
      try {
        rt.applyProfiles({ profiles: [{ name: "n", provider: "mock", model: "" }], active: "n" });
        const file = readConfigFile(path);
        expect(file.providers?.n?.provider).toBe("mock");
        expect(file.model?.active).toBe("n");
      } finally {
        rt.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
