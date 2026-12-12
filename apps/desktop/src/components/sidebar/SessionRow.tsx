import { useEffect, useRef } from "react";
import { Hourglass, Loader2, MessageSquare, MoreHorizontal, Pencil, Pin, PinOff, Trash2 } from "lucide-react";
import type { SessionMeta } from "@agent-platform/shared";
import type { SessionActivity } from "@/hooks/useAgent";
import { formatFullTime, formatRelativeTime } from "@/lib/time";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

interface SessionRowProps {
  session: SessionMeta;
  active: boolean;
  /** 运行中 / 等待审批（用于在列表中标识"正在对话"的会话）。 */
  activity?: SessionActivity;
  editing: boolean;
  editTitle: string;
  onSwitch: (id: string) => void;
  onStartRename: (session: SessionMeta) => void;
  onEditTitleChange: (title: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  onPin: (id: string, pinned: boolean) => void;
  onDelete: (session: SessionMeta) => void;
}

/**
 * 单条会话行：正常态（切换/更多操作）与内联重命名态。
 */
export function SessionRow({
  session,
  active,
  activity,
  editing,
  editTitle,
  onSwitch,
  onStartRename,
  onEditTitleChange,
  onCommitRename,
  onCancelRename,
  onPin,
  onDelete,
}: SessionRowProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  // Esc 取消时置位，跳过随后触发的 blur 保存。
  const skipBlurRef = useRef(false);

  // 进入编辑后聚焦并全选标题（autoFocus+onFocus.select 在受控输入上不可靠）。
  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  if (editing) {
    return (
      <div className="flex items-center gap-2 rounded-md bg-accent px-2 py-1.5">
        <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          ref={inputRef}
          value={editTitle}
          onChange={(e) => onEditTitleChange(e.target.value)}
          onBlur={() => {
            if (skipBlurRef.current) {
              skipBlurRef.current = false;
              return;
            }
            onCommitRename();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onCommitRename();
            } else if (e.key === "Escape") {
              e.preventDefault();
              skipBlurRef.current = true;
              onCancelRename();
            }
          }}
          className="min-w-0 flex-1 rounded border bg-background px-1 py-0.5 text-sm outline-none focus:ring-1 focus:ring-ring"
        />
      </div>
    );
  }

  return (
    <div className={cn("group flex items-center rounded-md hover:bg-accent", active && "bg-accent")}>
      <button
        type="button"
        onClick={() => onSwitch(session.id)}
        className="min-w-0 flex-1 px-2 py-1.5 text-left text-sm"
        title={`${session.title}${activity ? `（${activity === "running" ? "运行中" : "等待审批"}）` : ""}`}
      >
        <span className="flex min-w-0 items-center gap-2">
          <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{session.title}</span>
          {activity && (
            <span
              className={cn(
                "shrink-0",
                activity === "running" ? "text-sky-500" : "text-amber-500",
              )}
              title={activity === "running" ? "agent 运行中" : "等待你的审批或回答"}
            >
              {activity === "running" ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Hourglass className="size-3.5" />
              )}
            </span>
          )}
        </span>
        <span
          className="block truncate pl-6 text-[11px] text-muted-foreground"
          title={[formatFullTime(session.lastActiveAt), session.workspace].filter(Boolean).join("\n")}
        >
          {formatRelativeTime(session.lastActiveAt)}
          {session.workspace ? ` · ${session.workspace}` : ""}
        </span>
      </button>
      <div className="shrink-0 pr-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="更多操作"
              onClick={(e) => e.stopPropagation()}
              className="rounded p-1 text-muted-foreground hover:bg-background/60 hover:text-foreground"
            >
              <MoreHorizontal className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-36">
            <DropdownMenuItem onSelect={() => onPin(session.id, !session.pinned)}>
              {session.pinned ? <PinOff /> : <Pin />}
              {session.pinned ? "取消置顶" : "置顶"}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onStartRename(session)}>
              <Pencil />
              重命名
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => onDelete(session)}>
              <Trash2 />
              删除
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
