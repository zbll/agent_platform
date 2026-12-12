// 从 provider 的 Base URL 拉取可用模型列表（含上下文窗口），供设置页/聊天区使用。
//
// 各 provider 的列模型端点不同：
// - `openai-compatible`：OpenAI 风格 `GET {base}/models`（base 若已以 `/v1` 结尾则直接拼）；
// - `anthropic`：`GET {base}/v1/models`，需 `x-api-key` 与 `anthropic-version`；
// - `ollama`：`GET {base}/api/tags`（默认 `http://127.0.0.1:11434`）；
// - `mock`：固定返回 `mock-default`。
//
// 拉取失败不抛错，而是返回 `{ models: [], error }`，让前端回退到手动输入。

import type { ModelListResult } from "@agent-platform/shared";

/** 拉取模型的入参（key 由 core 从已保存的加密 key 解密后传入）。 */
export interface ModelListParams {
  provider: string;
  baseUrl?: string;
  apiKey?: string;
}

const FETCH_TIMEOUT_MS = 8_000;

// 从 provider 的模型条目里提取上下文窗口（不同厂商字段名不一致）。
function extractContextWindow(item: unknown): number | undefined {
  if (!item || typeof item !== "object") return undefined;
  const o = item as Record<string, unknown>;
  for (const key of ["context_length", "context_window", "max_model_len", "max_context_length", "max_input_tokens"]) {
    const v = o[key];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
    if (typeof v === "string" && /^\d+$/.test(v) && Number(v) > 0) return Number(v);
  }
  // OpenRouter 等把上下文放在 top_provider 里
  return extractContextWindow(o.top_provider);
}

// 汇总一组模型条目的上下文窗口（没有的模型不写入）。
function collectContextWindows(items: unknown[], idOf: (item: any) => string | undefined) {
  const map: Record<string, number> = {};
  for (const item of items) {
    const id = idOf(item);
    const window = extractContextWindow(item);
    if (id && window) map[id] = window;
  }
  return Object.keys(map).length > 0 ? map : undefined;
}

function trimBase(base: string | undefined, fallback: string): string {
  return (base && base.trim() ? base.trim() : fallback).replace(/\/+$/, "");
}

/**
 * 按 provider 拉取模型名列表与上下文窗口。
 *
 * @param params provider + 可选 baseUrl/key。
 * @returns 模型名、provider 返回的上下文窗口（可能为空）与失败原因。
 */
export async function listAvailableModels(params: ModelListParams): Promise<ModelListResult> {
  const key = params.apiKey;

  try {
    switch (params.provider) {
      case "mock":
        return { models: ["mock-default"] };

      case "ollama": {
        const base = trimBase(params.baseUrl, "http://127.0.0.1:11434");
        const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
        if (!res.ok) return { models: [], error: `HTTP ${res.status}` };
        const data = (await res.json()) as { models?: { name?: string }[] };
        const items = data.models ?? [];
        const models = items.map((m) => m.name).filter((x): x is string => !!x);
        return { models, contextWindows: collectContextWindows(items, (m) => m.name) };
      }

      case "anthropic": {
        const base = trimBase(params.baseUrl, "https://api.anthropic.com");
        const res = await fetch(`${base}/v1/models`, {
          headers: { "x-api-key": key ?? "", "anthropic-version": "2023-06-01" },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!res.ok) return { models: [], error: `HTTP ${res.status}` };
        const data = (await res.json()) as { data?: { id?: string }[] };
        const items = data.data ?? [];
        const models = items.map((m) => m.id).filter((x): x is string => !!x);
        return { models, contextWindows: collectContextWindows(items, (m) => m.id) };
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
            const items = data.data ?? [];
            const models = items.map((m) => m.id).filter((x): x is string => !!x);
            if (models.length) {
              return { models, contextWindows: collectContextWindows(items, (m) => m.id) };
            }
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
