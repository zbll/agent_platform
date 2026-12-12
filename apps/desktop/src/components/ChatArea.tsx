import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import type { ContextStats, ModelListResult, PendingAction, ProviderProfile } from "@agent-platform/shared";
import { Loader2, Send, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Markdown } from "@/components/Markdown";
import { MessageView } from "@/components/MessageView";
import { ContextMeter } from "@/components/ContextMeter";
import { ToolCard } from "@/components/ToolCard";
import { ToolGroupCard } from "@/components/ToolGroupCard";
import { ToolLog } from "@/components/ToolLog";
import { ApprovalPanel } from "@/components/ApprovalPanel";
import { AskPanel } from "@/components/AskPanel";
import { buildTimeline } from "@/lib/timeline";
import { statusFromResult, summarizeArgs } from "@/lib/toolDisplay";
import type { UiMessage, ToolLogEntry } from "@/hooks/useAgent";

interface ChatAreaProps {
  activeId: string | null;
  messages: UiMessage[];
  liveText: string;
  tools: ToolLogEntry[];
  /** 当前图节点（运行中用于显示"思考中/执行工具"等阶段）。 */
  phase: string | null;
  pendingAction: PendingAction | null;
  running: boolean;
  error: string | null;
  onSend: (text: string) => void;
  onCancel: () => void;
  onDecide: (allows: string[], always: string[]) => void;
  onAnswer: (text: string) => void;
  /** 配置档（用于取当前生效档的 Base URL 来拉模型）。 */
  profiles: ProviderProfile[];
  activeProfile: string | null;
  activeModel: string | null;
  /** 配置档保存/切换次数；变化时重拉模型列表（Key 改了但档名/地址不变也能刷新）。 */
  configRevision: number;
  /** 当前会话的上下文占用估算。 */
  context: ContextStats | null;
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

/** 桌面壳会注入 WS 地址；浏览器 dev 没有，需要另外起 core。 */
const inDesktopShell =
  typeof (globalThis as { __AGENT_WS_URL__?: unknown }).__AGENT_WS_URL__ === "string";

const PHASE_TEXT: Record<string, string> = {
  agent: "思考中…",
  approve: "等待审批…",
  ask: "等待回答…",
  execute_tools: "执行工具…",
};

function fmtContextWindow(n: number): string {
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

// 模型下拉项：provider 返回了上下文窗口时附带显示（如 128k）。
function modelOptionLabel(model: string, contexts: Record<string, number>): string {
  const window = contexts[model];
  return window ? `${model} · ${fmtContextWindow(window)}` : model;
}

/**
 * 主聊天区：消息（Markdown）+ 内联工具卡片 + 流式输出 + 输入框（右下角模型选择）。
 */
export function ChatArea(props: ChatAreaProps) {
  const {
    activeId,
    messages,
    liveText,
    tools,
    phase,
    pendingAction,
    running,
    error,
    onSend,
    onCancel,
    onDecide,
    onAnswer,
    profiles,
    activeProfile,
    activeModel,
    configRevision,
    context,
    onRefreshContext,
    onSelectModel,
    listModels,
  } = props;
  const [text, setText] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [modelContexts, setModelContexts] = useState<Record<string, number>>({});
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const activeProfileObj = profiles.find((p) => p.name === activeProfile);
  const timeline = useMemo(() => buildTimeline(messages), [messages]);

  // 新内容/流式追加时滚动到底部
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, liveText, tools, phase]);

  // 当前生效配置档变化时，从它的 Base URL 拉一次模型列表
  const provider = activeProfileObj?.provider;
  const baseUrl = activeProfileObj?.baseUrl;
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
        onRefreshContext();
      })
      .catch((e) => alive && setModelsError((e as Error).message))
      .finally(() => alive && setModelsLoading(false));
    return () => {
      alive = false;
    };
  }, [provider, baseUrl, activeProfile, configRevision, listModels, onRefreshContext]);

  // 配置档（模型）变化后上下文窗口可能变化，重拉一次占用统计。
  useEffect(() => {
    onRefreshContext();
  }, [configRevision, onRefreshContext]);

  const handleSend = () => {
    const t = text.trim();
    if (!t || running || !activeId) return;
    onSend(t);
    setText("");
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  if (!activeId) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
        <p className="max-w-xs text-center">
          选一个会话继续，或点左侧「新建」开始新对话。
          {!inDesktopShell && (
            <>
              <br />
              （先确保 core 已在运行：<code className="rounded bg-muted px-1">bun run core</code>）
            </>
          )}
        </p>
      </div>
    );
  }

  // 下拉候选：当前模型优先（即使不在列表里也保留），再拼已拉取的模型。
  const modelOptions = Array.from(new Set([...(activeModel ? [activeModel] : []), ...models]));

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {timeline.map((item) =>
          item.type === "message" ? (
            <MessageView key={item.key} message={item.message} />
          ) : item.type === "tool" ? (
            <ToolCard
              key={item.key}
              name={item.call.name}
              summary={summarizeArgs(item.call.argsText)}
              status={item.result ? statusFromResult(item.call.name, item.result.content) : "pending"}
              input={item.call.argsText}
              output={item.result?.content}
            />
          ) : (
            <ToolGroupCard key={item.key} calls={item.calls} />
          ),
        )}

        {/* 本轮正在执行的工具（完成后由上面的历史时间线接管）。 */}
        <ToolLog entries={tools} />

        {liveText && (
          <div className="flex justify-start">
            <div className="min-w-0 max-w-[85%] text-sm">
              <Markdown text={liveText} />
              <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-foreground/70 align-middle" />
            </div>
          </div>
        )}

        {running && !pendingAction && (
          <p className="flex items-center justify-center gap-2 pt-1 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            {(phase && PHASE_TEXT[phase]) ?? "运行中…"}
          </p>
        )}
      </div>

      {error && (
        <div className="border-t border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-destructive">{error}</div>
      )}

      <div className="border-t p-3">
        <div className="flex items-end gap-2">
          <Textarea
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            disabled={running}
            placeholder="输入消息，Enter 发送 / Shift+Enter 换行"
          />
          {running ? (
            <Button variant="outline" onClick={onCancel} aria-label="取消运行">
              <Square />
              取消
            </Button>
          ) : (
            <Button onClick={handleSend} disabled={!text.trim()} aria-label="发送">
              <Send />
              发送
            </Button>
          )}
        </div>
        {activeProfile && (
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
        )}
      </div>

      <ApprovalPanel action={pendingAction} onDecide={onDecide} />
      <AskPanel action={pendingAction} onAnswer={onAnswer} />
    </div>
  );
}
