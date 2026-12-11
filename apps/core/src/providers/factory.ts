import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { AppConfig } from "../config";
import { createMockChatModel } from "./mock";

/**
 * Provider 工厂：按配置创建统一接口的 chat model。
 * 图代码只依赖 BaseChatModel，不感知具体厂商。
 *
 * 后续接入方式（M2，待验证 bun 兼容性后实现）：
 *  - anthropic:          @langchain/anthropic 的 ChatAnthropic
 *  - openai-compatible:  @langchain/openai 的 ChatOpenAI（baseURL 指向豆包/通义等）
 *  - ollama:             @langchain/ollama 的 ChatOllama
 */
export function createChatModel(cfg: AppConfig): BaseChatModel {
  switch (cfg.provider) {
    case "mock":
      return createMockChatModel(cfg);
    case "anthropic":
      throw new Error(
        "provider=anthropic 尚未接入（M2：用 @langchain/anthropic 实现 ChatAnthropic）。",
      );
    case "openai-compatible":
      throw new Error(
        "provider=openai-compatible 尚未接入（M2：用 @langchain/openai ChatOpenAI + baseURL）。",
      );
    case "ollama":
      throw new Error("provider=ollama 尚未接入（M2：用 @langchain/ollama ChatOllama）。");
    default:
      throw new Error(`未知 provider: ${cfg.provider}（可用: mock）`);
  }
}