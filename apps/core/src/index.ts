import { loadConfig } from "./config";
import { AgentRuntime } from "./server/runtime";
import { startServer } from "./server/server";

/** core 入口：加载配置 → 构建运行时 → 起 WS 服务。 */
export function main() {
  const cfg = loadConfig();
  const runtime = new AgentRuntime(cfg);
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