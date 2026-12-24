import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

/**
 * 冒烟闭环：新建会话 → 发送需要工具的指令 → 审批 → 拿到工具结果与最终答复。
 *
 * 使用 mock provider，不需要网络或 API Key；工作区用仓库内相对路径，
 * 避免截图中出现本机绝对路径。
 */
test("mock 闭环：新建会话、审批工具并完成回复", async ({ page }) => {
  mkdirSync(".tmp/e2e-workspace", { recursive: true });

  // mock provider 没有用户配置档，首次引导会弹出；本用例聚焦聊天闭环，先跳过引导。
  await page.addInitScript(() => {
    localStorage.setItem("agent-platform-onboarding-dismissed", "1");
  });
  await page.goto("/");
  await expect(page.getByText("Agent Platform").first()).toBeVisible();

  await page.getByRole("button", { name: "新建" }).click();
  await page.getByPlaceholder("工作区目录（可选）").fill(".tmp/e2e-workspace");
  await page.getByRole("button", { name: "创建", exact: true }).click();

  const composer = page.getByPlaceholder("输入消息，Enter 发送 / Shift+Enter 换行");
  await composer.fill("帮我记录今天的工作");
  await composer.press("Enter");

  // write_memo 风险为 medium，应挂起等待审批。
  await expect(page.getByRole("button", { name: /批准 1 项/ })).toBeVisible();
  await page.getByRole("button", { name: /批准 1 项/ }).click();

  await expect(page.getByText("已为你执行完成。")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("写入文件")).toBeVisible();

  // 供 README 使用的界面截图。
  mkdirSync("docs/assets", { recursive: true });
  await page.screenshot({ path: "docs/assets/screenshot.png" });
});

test("首次启动引导：未配置 provider 时出现，可稍后配置", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("欢迎使用 Agent Platform")).toBeVisible();

  await page.getByRole("button", { name: "稍后配置" }).click();
  await expect(page.getByText("欢迎使用 Agent Platform")).toBeHidden();
  await expect(page.getByRole("button", { name: "新建" })).toBeVisible();
});

/**
 * 开发工具权限闭环：shell_run 审批三选项 →「始终允许」写工作区权限文件 → 二次执行免审批。
 */
test("shell_run 始终允许：写入工作区权限文件并二次免审批", async ({ page }) => {
  // core 进程 cwd 是 apps/core，用绝对路径避免相对路径落到别处。
  const ws = join(process.cwd(), ".tmp/e2e-workspace-shell");
  rmSync(join(ws, ".agent"), { recursive: true, force: true });
  mkdirSync(ws, { recursive: true });
  await page.addInitScript(() => {
    localStorage.setItem("agent-platform-onboarding-dismissed", "1");
  });
  await page.goto("/");

  await page.getByRole("button", { name: "新建" }).click();
  await page.getByPlaceholder("工作区目录（可选）").fill(ws);
  await page.getByRole("button", { name: "创建", exact: true }).click();

  const composer = page.getByPlaceholder("输入消息，Enter 发送 / Shift+Enter 换行");
  await composer.fill("执行命令");
  await composer.press("Enter");

  // shell_run 为 high 风险：审批卡片给出三选项（拒绝 / 本次运行 / 始终允许）。
  const alwaysBtn = page.getByRole("button", { name: /始终允许（Bash\(echo hello-from-shell:\*\)）/ });
  await expect(alwaysBtn).toBeVisible();
  await alwaysBtn.click();
  await page.getByRole("button", { name: /批准 1 项/ }).click();

  await expect(page.getByText("已为你执行完成。")).toBeVisible({ timeout: 20_000 });
  expect(
    JSON.parse(readFileSync(join(ws, ".agent", "settings.local.json"), "utf8")).permissions.allow,
  ).toContain("Bash(echo hello-from-shell:*)");

  // 第二次触发同一命令：命中权限规则，不再弹出审批。
  await composer.fill("执行命令");
  await composer.press("Enter");
  await expect(page.getByText("已为你执行完成。")).toHaveCount(2, { timeout: 20_000 });
  await expect(alwaysBtn).toBeHidden();
});
