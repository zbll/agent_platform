import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { ChatOpenAI } from "@langchain/openai";
import { ChatAnthropic } from "@langchain/anthropic";
import { ChatOllama } from "@langchain/ollama";
import type { AppConfig } from "../config";
import { createMockChatModel } from "./mock";

/**
 * Provider 工厂：按配置创建一个统一接口的 chat model（LangChain `BaseChatModel`）。
 *
 * 设计要点：
 * - **图代码不感知厂商**——agent 图只依赖 `BaseChatModel` 的统一接口
 *   （`bindTools` / `stream` / `invoke`），新增一个 provider 只需在
 *   这里加一个 case，图与协议零改动；
 * - **key 一律从环境变量读取**（{@link AppConfig.apiKeyEnvName} 指定变量名，
 *   默认 `AGENT_API_KEY`），不写入任何配置文件；
 * - OpenAI 兼容通道覆盖 DeepSeek / 豆包 / 通义等：只配置 `baseURL` 即可复用
 *   `@langchain/openai` 的实现（本机已用 DeepSeek 验证过）。
 *
 * @param cfg 运行配置（见 {loadConfig}）。
 * @returns 绑定好模型名/凭据的 ChatModel 实例。
 * @throws 未知 `provider` 名时抛错并列出可选值（拼写暴露在启动早期）。
 *
 * @example
 * ```ts
 * const cfg = loadConfig();                       // provider=openai-compatible
 * const model = createChatModel(cfg);             // ChatOpenAI → 可 bindTools/stream
 * const graph = buildGraph(model, checkpointer);  // 图代码只认 BaseChatModel
 * ```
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

/**
 * 当前 provider 是否具备可用的凭据（mock 与 ollama 本地模型无需 key）。
 *
 * 用于启动期与冒烟脚本在发起真实调用前快速自检，避免打到一半才因缺 key 报错。
 *
 * @param cfg 运行配置。
 * @returns 返回 true 表示可以发起真实模型调用；
 *          `mock`/`ollama` 恒为 true，其余 provider 取决于对应 key 环境变量是否已设置。
 *
 * @example
 * ```ts
 * if (!hasProviderCredentials(cfg)) {
 *   console.error("缺少 API key，请设置 " + cfg.apiKeyEnvName);
 *   process.exit(1);
 * }
 * ```
 */
export function hasProviderCredentials(cfg: AppConfig): boolean {
  if (cfg.provider === "mock" || cfg.provider === "ollama") return true;
  return Boolean(process.env[cfg.apiKeyEnvName ?? "AGENT_API_KEY"]);
}