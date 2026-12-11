import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { ChatOpenAI } from "@langchain/openai";
import { ChatAnthropic } from "@langchain/anthropic";
import { ChatOllama } from "@langchain/ollama";
import type { AppConfig } from "../config";
import { createMockChatModel } from "./mock";

/**
 * Provider 工厂：按配置创建统一接口的 chat model。
 * 图代码只依赖 BaseChatModel，不感知具体厂商。
 *
 * key 一律从环境变量读取（config.apiKeyEnvName 指定变量名，默认 AGENT_API_KEY），
 * 不写入任何配置文件。OpenAI 兼容通道覆盖 DeepSeek / 豆包 / 通义 / Ollama 等。
 */
export function createChatModel(cfg: AppConfig): BaseChatModel {
  switch (cfg.provider) {
    case "mock":
      return createMockChatModel(cfg);

    case "openai-compatible": {
      const apiKey = process.env[cfg.apiKeyEnvName ?? "AGENT_API_KEY"];
      return new ChatOpenAI({
        model: cfg.model,
        apiKey,
        ...(cfg.baseUrl ? { configuration: { baseURL: cfg.baseUrl } } : {}),
      });
    }

    case "anthropic": {
      const apiKey = process.env[cfg.apiKeyEnvName ?? "AGENT_API_KEY"];
      return new ChatAnthropic({ model: cfg.model, apiKey });
    }

    case "ollama":
      return new ChatOllama({
        model: cfg.model,
        ...(cfg.baseUrl ? { baseUrl: cfg.baseUrl } : {}),
      });

    default:
      throw new Error(
        `未知 provider: ${cfg.provider}（可用: mock / openai-compatible / anthropic / ollama）`,
      );
  }
}

/** 读 key 时避免把 key 打进全量日志（保持最小）。 */
export function hasProviderCredentials(cfg: AppConfig): boolean {
  if (cfg.provider === "mock" || cfg.provider === "ollama") return true;
  return Boolean(process.env[cfg.apiKeyEnvName ?? "AGENT_API_KEY"]);
}