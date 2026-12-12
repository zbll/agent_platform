import { useEffect, useRef } from "react";
import { MessageSquare, MoreHorizontal, Pencil, Pin, PinOff, Trash2 } from "lucide-react";
import type { SessionMeta } from "@agent-platform/shared";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

function fmtTime(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

interface SessionRowProps {
  session: SessionMeta;
  active: boolean;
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
        title={session.title}
      >
        <span className="flex items-center gap-2">
          <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{session.title}</span>
        </span>
        <span className="block truncate pl-6 text-[11px] text-muted-foreground">
          {session.workspace ? session.workspace : fmtTime(session.lastActiveAt)}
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
