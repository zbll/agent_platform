// 前端本地偏好：只影响界面，不参与 core 的沙箱/配置。
// 存储在 WebView 的 localStorage；清除应用数据或换机器后会恢复默认。

const ONBOARDING_KEY = "agent-platform-onboarding-dismissed";
const WORKSPACE_KEY = "agent-platform-default-workspace";

/** 用户是否跳过了首次启动引导。 */
export function onboardingDismissed(): boolean {
  try {
    return localStorage.getItem(ONBOARDING_KEY) === "1";
  } catch {
    return false;
  }
}

/** 记录跳过/完成引导（完成后不再自动弹出）。 */
export function setOnboardingDismissed(value: boolean): void {
  try {
    if (value) localStorage.setItem(ONBOARDING_KEY, "1");
    else localStorage.removeItem(ONBOARDING_KEY);
  } catch {
    // localStorage 不可用时忽略
  }
}

/** 新建会话时优先填入的默认工作区。 */
export function defaultWorkspace(): string {
  try {
    return localStorage.getItem(WORKSPACE_KEY) ?? "";
  } catch {
    return "";
  }
}

/** 保存默认工作区；空串表示不设置。 */
export function setDefaultWorkspace(path: string): void {
  try {
    const value = path.trim();
    if (value) localStorage.setItem(WORKSPACE_KEY, value);
    else localStorage.removeItem(WORKSPACE_KEY);
  } catch {
    // localStorage 不可用时忽略
  }
}
