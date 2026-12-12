import type { ToolLogEntry } from "@/hooks/useAgent";
import { summarizeArgs } from "@/lib/toolDisplay";
import { ToolCard } from "./ToolCard";
import { ToolGroupCard, type ToolGroupCall } from "./ToolGroupCard";

interface LiveRow {
  id: string;
  name: string;
  start?: ToolLogEntry;
  end?: ToolLogEntry;
}

/**
 * 运行中的工具日志：把同一 callId 的 start/end 合并成一行（运行中/完成/失败），
 * 多个连续调用实时折叠成「调用 N 个工具」，不必等切换会话重载。
 * 展开可看输入与输出摘要；历史记录中的工具卡片由会话时间线渲染。
 */
export function ToolLog({ entries }: { entries: ToolLogEntry[] }) {
  if (entries.length === 0) return null;

  const rows = new Map<string, LiveRow>();
  for (const e of entries) {
    let row = rows.get(e.id);
    if (!row) {
      row = { id: e.id, name: e.name };
      rows.set(e.id, row);
    }
    if (e.kind === "start") row.start = e;
    else row.end = e;
  }

  const calls: ToolGroupCall[] = [...rows.values()].map((r) => ({
    call: { id: r.id, name: r.name, argsText: r.start?.summary ?? "" },
    result: r.end
      ? { id: `live-${r.id}`, role: "tool", content: r.end.summary, ts: "" }
      : undefined,
    status: r.end ? (r.end.ok ? "success" : "failed") : "running",
  }));

  if (calls.length === 1) {
    const item = calls[0]!;
    return (
      <ToolCard
        name={item.call.name}
        summary={summarizeArgs(item.call.argsText)}
        status={item.status ?? "running"}
        input={item.call.argsText}
        output={item.result?.content}
        live
      />
    );
  }

  return <ToolGroupCard calls={calls} live />;
}
