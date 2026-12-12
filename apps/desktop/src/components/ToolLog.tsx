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

/** 按批次分组，再在批次内按 callId 合并 start/end。 */
function rowsByBatch(entries: ToolLogEntry[]): Map<number, Map<string, LiveRow>> {
  const batches = new Map<number, Map<string, LiveRow>>();
  for (const e of entries) {
    const batch = e.batch ?? 0;
    let rows = batches.get(batch);
    if (!rows) {
      rows = new Map();
      batches.set(batch, rows);
    }
    let row = rows.get(e.id);
    if (!row) {
      row = { id: e.id, name: e.name };
      rows.set(e.id, row);
    }
    if (e.kind === "start") row.start = e;
    else row.end = e;
  }
  return batches;
}

function toCalls(rows: Map<string, LiveRow>): ToolGroupCall[] {
  return [...rows.values()].map((r) => ({
    call: { id: r.id, name: r.name, argsText: r.start?.summary ?? "" },
    result: r.end
      ? { id: `live-${r.id}`, role: "tool", content: r.end.summary, ts: "" }
      : undefined,
    status: r.end ? (r.end.ok ? "success" : "failed") : "running",
    startedAt: r.start?.ts,
  }));
}

/**
 * 运行中的工具日志：同一 callId 的 start/end 合并成一行（运行中/完成/失败），
 * 同一批次的多个调用实时折叠成「调用 N 个工具」；不同 agent/approve 轮次的
 * 工具批次分开显示，不必等切换会话重载。
 */
export function ToolLog({ entries }: { entries: ToolLogEntry[] }) {
  if (entries.length === 0) return null;

  return (
    <div className="space-y-1">
      {[...rowsByBatch(entries)].map(([batch, rows]) => {
        const calls = toCalls(rows);
        if (calls.length === 1) {
          const item = calls[0]!;
          return (
            <ToolCard
              key={`batch-${batch}`}
              name={item.call.name}
              summary={summarizeArgs(item.call.argsText)}
              status={item.status ?? "running"}
              input={item.call.argsText}
              output={item.result?.content}
              live
              startedAt={item.startedAt}
            />
          );
        }
        return <ToolGroupCard key={`batch-${batch}`} calls={calls} live />;
      })}
    </div>
  );
}
