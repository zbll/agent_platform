/**
 * 从 provider 的 Base URL 拉取可用模型列表，供设置页动态选择模型名。
 *
 * 各 provider 的列模型端点不同：
 * - `openai-compatible`：OpenAI 风格 `GET {base}/models`（base 若已以 `/v1` 结尾则直接拼）；
 * - `anthropic`：`GET {base}/v1/models`，需 `x-api-key` 与 `anthropic-version`；
 * - `ollama`：`GET {base}/api/tags`（默认 `http://127.0.0.1:11434`）；
 * - `mock`：固定返回 `mock-default`。
 *
 * 拉取失败不抛错，而是返回 `{ models: [], error }`，让前端回退到手动输入。
 */

/** 拉取模型的入参（key 缺省时由 core 用环境变量兜底）。 */
export interface ModelListParams {
  provider: string;
  baseUrl?: string;
  apiKey?: string;
  apiKeyEnvName?: string;
}

/** 拉取结果：成功给 models，失败给 error（两者互斥地有用）。 */
export interface ModelListResult {
  models: string[];
  error?: string;
}

const FETCH_TIMEOUT_MS = 8_000;

function trimBase(base: string | undefined, fallback: string): string {
  return (base && base.trim() ? base.trim() : fallback).replace(/\/+$/, "");
}

/**
 * 按 provider 拉取模型名列表。
 * @param params provider + 可选 baseUrl/key
 * @param env 环境变量快照（测试可注入；默认 process.env）
 */
export async function listAvailableModels(
  params: ModelListParams,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ModelListResult> {
  const key = params.apiKey ?? env[params.apiKeyEnvName ?? "AGENT_API_KEY"];

  try {
    switch (params.provider) {
      case "mock":
        return { models: ["mock-default"] };

      case "ollama": {
        const base = trimBase(params.baseUrl, "http://127.0.0.1:11434");
        const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
        if (!res.ok) return { models: [], error: `HTTP ${res.status}` };
        const data = (await res.json()) as { models?: { name?: string }[] };
        const models = (data.models ?? []).map((m) => m.name).filter((x): x is string => !!x);
        return { models };
      }

      case "anthropic": {
        const base = trimBase(params.baseUrl, "https://api.anthropic.com");
        const res = await fetch(`${base}/v1/models`, {
          headers: { "x-api-key": key ?? "", "anthropic-version": "2023-06-01" },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!res.ok) return { models: [], error: `HTTP ${res.status}` };
        const data = (await res.json()) as { data?: { id?: string }[] };
        const models = (data.data ?? []).map((m) => m.id).filter((x): x is string => !!x);
        return { models };
      }

      case "openai-compatible":
      default: {
        const base = trimBase(params.baseUrl, "");
        if (!base) return { models: [], error: "缺少 Base URL" };
        // base 已带 /v1 就直接拼 /models；否则两个候选都试一次。
        const candidates = base.endsWith("/v1") ? [`${base}/models`] : [`${base}/models`, `${base}/v1/models`];
        let lastErr = "";
        for (const url of candidates) {
          try {
            const res = await fetch(url, {
              headers: key ? { authorization: `Bearer ${key}` } : {},
              signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            });
            if (!res.ok) {
              lastErr = `HTTP ${res.status}`;
              continue;
            }
            const data = (await res.json()) as { data?: { id?: string }[] };
            const models = (data.data ?? []).map((m) => m.id).filter((x): x is string => !!x);
            if (models.length) return { models };
            lastErr = "返回无模型";
          } catch (e) {
            lastErr = e instanceof Error ? e.message : String(e);
          }
        }
        return { models: [], error: lastErr || "无法获取模型列表" };
      }
    }
  } catch (e) {
    return { models: [], error: e instanceof Error ? e.message : String(e) };
  }
}
