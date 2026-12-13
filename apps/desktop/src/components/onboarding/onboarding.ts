import type { ProviderProfile } from "@agent-platform/shared";

/** 首次引导创建的配置档名。 */
export const ONBOARDING_PROFILE_NAME = "默认配置";

/** 首次引导表单。 */
export interface OnboardingInput {
  provider: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  workspace: string;
}

/**
 * 校验首次引导输入。
 *
 * @param input 表单值。
 * @returns 错误文案；通过时返回 null。
 */
export function validateOnboarding(input: OnboardingInput): string | null {
  if (!input.model.trim()) return "请填写模型名";
  const baseUrl = input.baseUrl.trim();
  if (input.provider === "openai-compatible" && !baseUrl) return "OpenAI 兼容端点需要 Base URL";
  if (baseUrl) {
    try {
      const parsed = new URL(baseUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error();
    } catch {
      return "Base URL 必须是 http/https 地址";
    }
  }
  if (input.provider === "anthropic" && !input.apiKey.trim()) return "Anthropic 需要 API Key";
  return null;
}

/**
 * 表单 → 配置档（不含 key）。
 *
 * @param input 已校验的表单值。
 * @returns 用于 `config.saveProfiles` 的配置档。
 */
export function onboardingProfile(input: OnboardingInput): ProviderProfile {
  return {
    name: ONBOARDING_PROFILE_NAME,
    provider: input.provider,
    model: input.model.trim(),
    baseUrl: input.baseUrl.trim() || undefined,
  };
}

/**
 * 表单 → 待保存的 key 映射。
 *
 * @param input 表单值。
 * @returns 有 key 时返回 `{ 配置名: key }`，否则 undefined。
 */
export function onboardingKeys(input: OnboardingInput): Record<string, string> | undefined {
  const apiKey = input.apiKey.trim();
  return apiKey ? { [ONBOARDING_PROFILE_NAME]: apiKey } : undefined;
}
