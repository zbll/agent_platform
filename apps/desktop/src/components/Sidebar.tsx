import { MessageSquare, Plus } from "lucide-react";
import type { SessionMeta } from "@agent-platform/shared";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ConnectionState } from "@/hooks/useAgent";

interface SidebarProps {
  sessions: SessionMeta[];
  activeId: string | null;
  conn: ConnectionState;
  onNew: () => void;
  onSwitch: (id: string) => void;
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 左侧会话列表：新建 / 切换 / 连接状态。 */
export function Sidebar({ sessions, activeId, conn, onNew, onSwitch }: SidebarProps) {
  return (
    <aside className="flex w-64 shrink-0 flex-col border-r bg-sidebar text-sidebar-foreground">
      <div className="flex items-center gap-2 border-b p-3">
        <span className="text-sm font-semibold">会话</span>
        <Button size="sm" className="ml-auto" onClick={onNew}>
          <Plus />
          新建
        </Button>
      </div>
      <nav className="flex-1 space-y-1 overflow-y-auto p-2">
        {sessions.length === 0 && (
          <p className="px-2 py-6 text-center text-xs text-muted-foreground">还没有会话，点「新建」开始</p>
        )}
        {sessions.map((s) => (
          <button
            key={s.id}
            onClick={() => onSwitch(s.id)}
            className={cn(
              "w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent",
              activeId === s.id && "bg-accent",
            )}
          >
            <span className="flex items-center gap-2">
              <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{s.title}</span>
            </span>
            <span className="block pl-6 text-[11px] text-muted-foreground">{fmtTime(s.lastActiveAt)}</span>
          </button>
        ))}
      </nav>
      <div className="flex items-center gap-2 border-t p-2.5 text-xs text-muted-foreground">
        <span
          className={cn(
            "size-2 rounded-full",
            conn === "connected" ? "bg-emerald-500" : conn === "connecting" ? "bg-amber-400" : "bg-red-500",
          )}
        />
        {conn === "connected" ? "core 已连接" : conn === "connecting" ? "连接中…" : "连接断开"}
      </div>
    </aside>
  );
}