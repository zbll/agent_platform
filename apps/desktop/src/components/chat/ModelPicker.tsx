import { useEffect, useRef, useState } from "react";
import type { ContextStats, ModelListResult, ProviderProfile } from "@agent-platform/shared";
import { ContextMeter } from "@/components/ContextMeter";

interface ModelPickerProps {
  profiles: ProviderProfile[];
  activeProfile: string | null;
  activeModel: string | null;
  /** 配置档保存/切换次数；变化时重拉模型列表。 */
  configRevision: number;
  /** 当前会话的上下文占用估算。 */
  context: ContextStats | null;
  running: boolean;
  /** 重新拉取上下文占用（打开面板或配置变化时）。 */
  onRefreshContext: () => void;
  /** 选中模型后写回当前生效档。 */
  onSelectModel: (model: string) => void;
  /** 从 Base URL 拉取模型列表（用当前生效档已保存的 key）。 */
  listModels: (params: {
    provider: string;
    baseUrl?: string;
    profileName?: string;
    apiKey?: string;
  }) => Promise<ModelListResult>;
}

function fmtContextWindow(n: number): string {
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

/** 模型下拉项：provider 返回了上下文窗口时附带显示（如 128k）。 */
function modelOptionLabel(model: string, contexts: Record<string, number>): string {
  const window = contexts[model];
  return window ? `${model} · ${fmtContextWindow(window)}` : model;
}

/**
 * 模型选择器：按当前配置档的 Base URL 拉取模型列表，右侧显示上下文占用。
 *
 * Key 变更（configRevision 自增）时重新拉取；列表返回的上下文窗口会缓存到 core，
 * 并触发一次占用统计刷新。
 */
export function ModelPicker({
  profiles,
  activeProfile,
  activeModel,
  configRevision,
  context,
  running,
  onRefreshContext,
  onSelectModel,
  listModels,
}: ModelPickerProps) {
  const [models, setModels] = useState<string[]>([]);
  const [modelContexts, setModelContexts] = useState<Record<string, number>>({});
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);

  const activeProfileObj = profiles.find((p) => p.name === activeProfile);
  const provider = activeProfileObj?.provider;
  const baseUrl = activeProfileObj?.baseUrl;

  // 上下文刷新回调随激活会话变化；用 ref 读取最新值，避免把会话切换带进模型列表的依赖。
  const refreshContextRef = useRef(onRefreshContext);
  useEffect(() => {
    refreshContextRef.current = onRefreshContext;
  }, [onRefreshContext]);

  // 当前生效配置档变化时，从它的 Base URL 拉一次模型列表。
  // 只依赖配置维度：切换会话不会重新拉取模型列表。
  // biome-ignore lint/correctness/useExhaustiveDependencies: configRevision 只作"配置档被修改"的触发器
  useEffect(() => {
    if (!provider) {
      setModels([]);
      return;
    }
    let alive = true;
    setModelsLoading(true);
    setModelsError(null);
    listModels({ provider, baseUrl, profileName: activeProfile ?? undefined })
      .then((r) => {
        if (!alive) return;
        setModels(r.models);
        setModelContexts(r.contextWindows ?? {});
        setModelsError(r.error ?? null);
        // 模型列表拉完后，core 已缓存 provider 返回的 context_window，刷新占用统计。
        refreshContextRef.current();
      })
      .catch((e) => alive && setModelsError((e as Error).message))
      .finally(() => alive && setModelsLoading(false));
    return () => {
      alive = false;
    };
  }, [provider, baseUrl, activeProfile, configRevision, listModels]);

  // 配置档（模型/Key）变化后上下文窗口可能变化，重拉一次占用统计；
  // 会话切换由 switchSession 自己取 context，不在这里重复请求。
  // biome-ignore lint/correctness/useExhaustiveDependencies: configRevision 只作"配置档被修改"的触发器
  useEffect(() => {
    refreshContextRef.current();
  }, [configRevision]);

  if (!activeProfile) return null;

  // 下拉候选：当前模型优先（即使不在列表里也保留），再拼已拉取的模型。
  const modelOptions = Array.from(new Set([...(activeModel ? [activeModel] : []), ...models]));

  return (
    <div className="mt-1.5 flex items-center justify-end gap-1.5">
      <span className="text-[11px] text-muted-foreground" title="当前生效配置档">
        {activeProfile}
      </span>
      {modelsLoading && <span className="text-[11px] text-muted-foreground">获取模型中…</span>}
      {modelsError && !modelsLoading && (
        <span className="text-[11px] text-amber-600" title={modelsError}>
          模型获取失败
        </span>
      )}
      <select
        value={activeModel ?? ""}
        onChange={(e) => {
          if (e.target.value) onSelectModel(e.target.value);
        }}
        disabled={running || modelsLoading}
        aria-label="选择模型"
        title="选择模型（从 Base URL 拉取）"
        className="h-6 max-w-[240px] rounded border border-input bg-background px-1.5 text-[11px] text-muted-foreground outline-none hover:text-foreground disabled:opacity-50"
      >
        {!activeModel && <option value="">选择模型</option>}
        {modelOptions.map((m) => (
          <option key={m} value={m}>
            {modelOptionLabel(m, modelContexts)}
          </option>
        ))}
      </select>
      <ContextMeter stats={context} onRefresh={onRefreshContext} />
    </div>
  );
}
