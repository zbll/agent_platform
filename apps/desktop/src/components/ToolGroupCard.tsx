import { ChevronRight, Wrench } from "lucide-react";
import type { ToolCallDto } from "@agent-platform/shared";
import type { UiMessage } from "@/hooks/useAgent";
import {
  aggregateToolStatus,
  statusFromResult,
  summarizeArgs,
  toolLabel,
  type ToolStatus,
} from "@/lib/toolDisplay";
import { ToolCard, ToolStatusLabel } from "./ToolCard";

export interface ToolGroupCall {
  call: ToolCallDto;
  result?: UiMessage;
  /** 实时日志已有明确状态（如 end 事件的 ok）；缺省时按 result 推断。 */
  status?: ToolStatus;
  /** 工具开始执行的毫秒时间戳（运行中计时用）。 */
  startedAt?: number;
}

/**
 * 连续工具调用折叠组：一次运行里多个工具调用且中间没有其他输出时，
 * 合并成一行「调用 N 个工具」，展开后逐个查看输入/输出。
 */
export function ToolGroupCard({ calls, live }: { calls: ToolGroupCall[]; live?: boolean }) {
  const statusOf = ({ call, result, status }: ToolGroupCall): ToolStatus =>
    status ?? (result ? statusFromResult(call.name, result.content) : "pending");
  const statuses = calls.map(statusOf);
  const status = aggregateToolStatus(statuses);
  // 组内仍有运行中的调用时，用最早开始的那个开始时间计时。
  const runningStarts = calls
    .filter((item) => statusOf(item) === "running")
    .map((item) => item.startedAt)
    .filter((t): t is number => t !== undefined);
  const startedAt = runningStarts.length ? Math.min(...runningStarts) : undefined;
  const labels = [...new Set(calls.map(({ call }) => toolLabel(call.name)))];
  const summary = labels.slice(0, 3).join("、") + (labels.length > 3 ? " …" : "");

  return (
    <details className="group w-full rounded-md border bg-card text-xs">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-1.5 [&::-webkit-details-marker]:hidden">
        <Wrench className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="shrink-0 font-medium">调用 {calls.length} 个工具</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{summary}</span>
        <ToolStatusLabel status={status} startedAt={startedAt} />
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
      </summary>
      <div className="space-y-1 border-t p-1.5">
        {calls.map((item) => (
          <ToolCard
            key={item.call.id}
            name={item.call.name}
            summary={summarizeArgs(item.call.argsText)}
            status={statusOf(item)}
            input={item.call.argsText}
            output={item.result?.content}
            live={live}
            startedAt={item.startedAt}
          />
        ))}
      </div>
    </details>
  );
}
