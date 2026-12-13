import { describe, expect, it } from "bun:test";
import {
  ONBOARDING_PROFILE_NAME,
  onboardingKeys,
  onboardingProfile,
  validateOnboarding,
} from "../src/components/onboarding/onboarding";

const base = {
  provider: "openai-compatible",
  model: "deepseek-chat",
  baseUrl: "https://api.deepseek.com",
  apiKey: "sk-x",
  workspace: "D:/work",
};

describe("首次启动引导", () => {
  it("OpenAI 兼容需要模型与 Base URL", () => {
    expect(validateOnboarding(base)).toBeNull();
    expect(validateOnboarding({ ...base, model: " " })).toMatch(/模型名/);
    expect(validateOnboarding({ ...base, baseUrl: "" })).toMatch(/Base URL/);
    expect(validateOnboarding({ ...base, baseUrl: "ftp://x" })).toMatch(/http\/https/);
  });

  it("Anthropic 需要 Key；Ollama 不需要", () => {
    const anthropic = { ...base, provider: "anthropic", apiKey: "" };
    expect(validateOnboarding(anthropic)).toMatch(/API Key/);
    expect(
      validateOnboarding({
        ...base,
        provider: "ollama",
        baseUrl: "http://127.0.0.1:11434",
        apiKey: "",
        model: "llama3.1",
      }),
    ).toBeNull();
  });

  it("生成默认配置档与 key 映射", () => {
    expect(onboardingProfile(base)).toEqual({
      name: ONBOARDING_PROFILE_NAME,
      provider: "openai-compatible",
      model: "deepseek-chat",
      baseUrl: "https://api.deepseek.com",
    });
    expect(onboardingKeys(base)).toEqual({ [ONBOARDING_PROFILE_NAME]: "sk-x" });
    expect(onboardingKeys({ ...base, apiKey: " " })).toBeUndefined();
  });
});
