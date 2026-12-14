import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Markdown } from "@/components/Markdown";
import { MessageView } from "@/components/MessageView";
import { ToolCard } from "@/components/ToolCard";
import { ToolGroupCard } from "@/components/ToolGroupCard";
import { ToolLog } from "@/components/ToolLog";
import { buildTimeline } from "@/lib/timeline";
import { buildCopyTexts } from "@/lib/messageText";
import { statusFromResult, summarizeArgs } from "@/lib/toolDisplay";
import type { PendingAction } from "@agent-platform/shared";
import type { LiveItem, ToolLogEntry, UiMessage } from "@/hooks/useAgent";

const PHASE_TEXT: Record<string, string> = {
  agent: "思考中…",
  approve: "等待审批…",
  ask: "等待回答…",
  execute_tools: "执行工具…",
};

interface ConversationViewProps {
  messages: UiMessage[];
  /** 本轮已固化的文本/工具批次，按发生顺序交错渲染。 */
  liveItems: LiveItem[];
  liveText: string;
  tools: ToolLogEntry[];
  /** 当前图节点（运行中用于显示"思考中/执行工具"等阶段）。 */
  phase: string | null;
  pendingAction: PendingAction | null;
  running: boolean;
  /** 从某条消息处新建分支（含该消息）。 */
  onBranch: (indexInclusive: number) => void;
  /** 回放该用户消息：移除其后的对话并重新生成。 */
  onReplay: (messageIndex: number) => void;
  /** 编辑该用户消息：移除其后的对话并用新文本重新生成。 */
  onEdit: (messageIndex: number, content: string) => void;
}

/**
 * 会话视图：历史消息/工具卡片 + 本轮流式输出 + 运行阶段，并在追加内容时滚动到底部。
 */
export function ConversationView({
  messages,
  liveItems,
  liveText,
  tools,
  phase,
  pendingAction,
  running,
  onBranch,
  onReplay,
  onEdit,
}: ConversationViewProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const busy = running || Boolean(pendingAction);
  // 实时工具日志里已有的调用由下方 liveItems 展示，历史时间线跳过它们，
  // 避免切回运行中的会话时同一调用出现"无结果"和"运行中"两张卡片。
  const liveCallIds = useMemo(() => new Set(tools.map((e) => e.id)), [tools]);
  const timeline = useMemo(() => buildTimeline(messages, liveCallIds), [messages, liveCallIds]);
  // 消息 id → 在权威消息列表中的下标（分支/回放/编辑要传给 core）。
  // system 记录（如压缩边界）不占用 core 的消息下标，计算时跳过。
  const indexById = useMemo(() => {
    const map = new Map<string, number>();
    let index = 0;
    for (const m of messages) {
      if (m.role === "system") continue;
      map.set(m.id, index++);
    }
    return map;
  }, [messages]);
  // agent 最终答复的复制文本：该轮所有 agent 输出按换行拼接（多轮 ReAct）。
  const copyTextById = useMemo(() => buildCopyTexts(messages), [messages]);
  // 定时刷新"现在"，让消息旁的「刚刚 / N 分钟前」不会停在旧值。
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  // 新内容/流式追加时滚动到底部。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 依赖项只作"内容变化"的触发器，滚动逻辑不读取它们的值
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, liveItems, liveText, tools, phase]);

  return (
    <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
      {timeline.map((item) =>
        item.type === "message" ? (
          <MessageView
            key={item.key}
            message={item.message}
            now={now}
            messageIndex={indexById.get(item.message.id)}
            copyText={copyTextById.get(item.message.id)}
            busy={busy}
            onBranch={onBranch}
            onReplay={onReplay}
            onEdit={onEdit}
          />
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

      {/* 本轮实时内容：文本与工具批次按实际发生顺序交错，完成后由历史时间线接管。 */}
      {liveItems.map((item) =>
        item.kind === "message" ? (
          <MessageView key={item.message.id} message={item.message} now={now} live />
        ) : (
          <ToolLog
            key={`tool-batch-${item.batch}`}
            entries={tools.filter((e) => (e.batch ?? 0) === item.batch)}
          />
        ),
      )}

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
  );
}
