import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

// 每次运行用独立临时目录，避免污染本机 ~/.agent-platform 与会话数据。
const tmp = mkdtempSync(path.join(tmpdir(), "agent-platform-e2e-"));

/**
 * Playwright 端到端配置：同时拉起 core（mock provider）与 Vite 前端。
 *
 * 使用独立端口（8876 / 5273），不占用开发中的 8765 / 5173。
 * E2E 文件使用 `*.e2e.ts` 后缀，避免被 `bun test` 当作单测收集。
 */
export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: "http://127.0.0.1:5273",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    colorScheme: "dark",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "bun run core",
      url: "http://127.0.0.1:8876/healthz",
      timeout: 30_000,
      env: {
        AGENT_MODEL_PROVIDER: "mock",
        AGENT_HOST: "127.0.0.1",
        AGENT_PORT: "8876",
        AGENT_DB_PATH: path.join(tmp, "agent.db"),
        AGENT_CONFIG_PATH: path.join(tmp, "config.toml"),
        AGENT_WS_TOKEN: "",
      },
    },
    {
      command: "bun run --cwd apps/desktop dev -- --port 5273 --host 127.0.0.1",
      url: "http://127.0.0.1:5273",
      timeout: 60_000,
      env: {
        VITE_AGENT_URL: "ws://127.0.0.1:8876",
      },
    },
  ],
});
