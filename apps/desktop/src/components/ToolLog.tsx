import { Wrench } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ToolLogEntry } from "@/hooks/useAgent";

/** 工具生命周期日志条（tool 事件）：展开工具调用视图的骨架。 */
export function ToolLog({ entries }: { entries: ToolLogEntry[] }) {
  if (entries.length === 0) return null;
  return (
    <div className="space-y-1 px-1">
      {entries.map((e) => (
        <div key={e.id + e.kind} className="flex items-center gap-2 rounded-md border bg-card px-2.5 py-1.5 text-xs">
          <Wrench className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="shrink-0 font-medium">{e.name}</span>
          {e.kind === "start" ? (
            <span className="min-w-0 truncate text-muted-foreground">{e.summary}</span>
          ) : (
            <span className={cn("shrink-0", e.ok ? "text-emerald-600" : "text-red-600")}>
              {e.ok ? "完成" : "失败"}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}