import { join } from "node:path";
import {
  DEFAULT_CONFIG_PATH,
  loadConfig,
  readConfigFile,
  readMcpJsonFile,
  readProfiles,
} from "./config";
import { AgentRuntime } from "./server/runtime";
import { startServer } from "./server/server";

/**
 * core 入口：加载配置 → 构建运行时 → 起 WS 服务。
 *
 * 进程生命周期内
 * 运行 `bun run core`（或 `bun --cwd apps/core start`）即执行本函数；
 * 正常退出用 `run.cancel` 或 Ctrl-C（注册的 SIGINT/SIGTERM 处理器会先停服务）。
 *
 * @example
 * ```bash
 * # 零依赖冒烟（mock provider，无需 key/网络）
 * bun run core
 * # 接真实模型（OpenAI 兼容，如 DeepSeek）
 * AGENT_MODEL_PROVIDER=openai-compatible AGENT_MODEL_NAME=deepseek-chat \
 * AGENT_BASE_URL=https://api.deepseek.com AGENT_API_KEY=sk-xxx bun run core
 * ```
 */
export function main() {
  // 持久化配置（设置页写入的 config.toml）叠加在环境变量之上；mcp/search 段用于扩展工具与搜索。
  const cfgPath = process.env.AGENT_CONFIG_PATH ?? DEFAULT_CONFIG_PATH;
  const fileCfg = readConfigFile(cfgPath);
  const cfg = loadConfig(process.env, fileCfg);

  // 项目级 .mcp.json（Claude Code 风格）；同名的 config.toml 配置优先。
  const mcpJsonPath = process.env.AGENT_MCP_JSON ?? join(process.cwd(), ".mcp.json");
  let projectMcp = {};
  try {
    projectMcp = readMcpJsonFile(mcpJsonPath);
  } catch (err) {
    console.warn(`[core] 忽略项目级 MCP 配置: ${(err as Error).message}`);
  }

  const runtime = new AgentRuntime(cfg, {
    configPath: cfgPath,
    mcp: fileCfg.mcp,
    projectMcp,
    profiles: readProfiles(fileCfg),
    search: fileCfg.search,
    skillsDir: process.env.AGENT_SKILLS_DIR?.trim() || undefined,
  });
  const server = startServer(cfg, runtime);

  // 让外部（如 smoke 脚本）能优雅退出。
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, () => {
      server.stop();
      process.exit(0);
    });
  }
}

main();

// 导出便于测试直接引用的部分。
export * from "./config";
export * from "./server/runtime";