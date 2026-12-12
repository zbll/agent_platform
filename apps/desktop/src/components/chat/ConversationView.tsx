import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Markdown } from "@/components/Markdown";
import { MessageView } from "@/components/MessageView";
import { ToolCard } from "@/components/ToolCard";
import { ToolGroupCard } from "@/components/ToolGroupCard";
import { ToolLog } from "@/components/ToolLog";
import { buildTimeline } from "@/lib/timeline";
import { statusFromResult, summarizeArgs } from "@/lib/toolDisplay";
import type { PendingAction } from "@agent-platform/shared";
import type { ToolLogEntry, UiMessage } from "@/hooks/useAgent";

const PHASE_TEXT: Record<string, string> = {
  agent: "思考中…",
  approve: "等待审批…",
  ask: "等待回答…",
  execute_tools: "执行工具…",
};

interface ConversationViewProps {
  messages: UiMessage[];
  liveText: string;
  tools: ToolLogEntry[];
  /** 当前图节点（运行中用于显示"思考中/执行工具"等阶段）。 */
  phase: string | null;
  pendingAction: PendingAction | null;
  running: boolean;
}

/**
 * 会话视图：历史消息/工具卡片 + 本轮流式输出 + 运行阶段，并在追加内容时滚动到底部。
 */
export function ConversationView({
  messages,
  liveText,
  tools,
  phase,
  pendingAction,
  running,
}: ConversationViewProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const timeline = useMemo(() => buildTimeline(messages), [messages]);
  // 定时刷新"现在"，让消息旁的「刚刚 / N 分钟前」不会停在旧值。
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  // 新内容/流式追加时滚动到底部。
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, liveText, tools, phase]);

  return (
    <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
      {timeline.map((item) =>
        item.type === "message" ? (
          <MessageView key={item.key} message={item.message} now={now} />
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
  );
}
