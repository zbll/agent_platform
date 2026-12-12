import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  MessageSquare,
  Monitor,
  Moon,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Settings,
  Sun,
  Trash2,
} from "lucide-react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type { ThemePreference } from "@/hooks/useTheme";
import type { SessionMeta } from "@agent-platform/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { ConnectionState } from "@/hooks/useAgent";

interface SidebarProps {
  sessions: SessionMeta[];
  activeId: string | null;
  conn: ConnectionState;
  theme: ThemePreference;
  onThemeChange: (theme: ThemePreference) => void;
  onNew: (workspace?: string) => void;
  onSwitch: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onPin: (id: string, pinned: boolean) => void;
  onDelete: (id: string) => void;
  onOpenSettings: () => void;
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 置顶分组在折叠状态表里的键（工作区分组用工作区路径、空串用默认键）。 */
const PINNED_KEY = "__pinned__";
const DEFAULT_WS_KEY = "";

/** 只有桌面壳内才有原生目录选择器；浏览器 dev 仍可手填。 */
const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

function groupByWorkspace(sessions: SessionMeta[]): Array<{ key: string; label: string; items: SessionMeta[] }> {
  const map = new Map<string, SessionMeta[]>();
  for (const s of sessions) {
    const key = s.workspace ?? DEFAULT_WS_KEY;
    const arr = map.get(key);
    if (arr) arr.push(s);
    else map.set(key, [s]);
  }
  return [...map.entries()].map(([key, items]) => ({
    key,
    label: key || "默认工作区",
    items,
  }));
}

/**
 * 左侧会话列表：新建 / 切换 / 重命名 / 置顶，按工作区分组且分组可折叠。
 */
export function Sidebar({
  sessions,
  activeId,
  conn,
  theme,
  onThemeChange,
  onNew,
  onSwitch,
  onRename,
  onPin,
  onDelete,
  onOpenSettings,
}: SidebarProps) {
  const [open, setOpen] = useState(false);
  const [workspace, setWorkspace] = useState("");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [pickError, setPickError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<SessionMeta | null>(null);
  // 内联重命名：Esc 时置位跳过本次失焦保存。
  const skipSaveRef = useRef(false);
  const editInputRef = useRef<HTMLInputElement | null>(null);

  // 进入编辑后聚焦并全选标题（autoFocus+onFocus.select 在受控输入上不可靠）。
  useEffect(() => {
    if (editingId) {
      editInputRef.current?.focus();
      editInputRef.current?.select();
    }
  }, [editingId]);

  const pinned = useMemo(() => sessions.filter((s) => s.pinned), [sessions]);
  const groups = useMemo(() => groupByWorkspace(sessions.filter((s) => !s.pinned)), [sessions]);

  const toggleGroup = (key: string) =>
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));

  const confirmNew = () => {
    onNew(workspace.trim() || undefined);
    setWorkspace("");
    setOpen(false);
  };

  // 调系统目录选择器（Tauri 环境）；返回的绝对路径写回输入框。
  const pickWorkspace = async () => {
    setPickError(null);
    try {
      const chosen = await openDialog({ directory: true, multiple: false, title: "选择工作区目录" });
      if (typeof chosen === "string" && chosen) setWorkspace(chosen);
    } catch (err) {
      // 浏览器 dev 无原生选择器；桌面壳里失败时把原因显示出来，便于排查权限/IPC 问题。
      setPickError(err instanceof Error ? err.message : String(err));
    }
  };

  const startRename = (s: SessionMeta) => {
    skipSaveRef.current = false;
    setEditingId(s.id);
    setEditTitle(s.title);
  };
  // 失焦保存：标题非空且有变化才提交；Esc 触发时跳过。
  const commitEdit = () => {
    const id = editingId;
    const skip = skipSaveRef.current;
    skipSaveRef.current = false;
    setEditingId(null);
    if (skip || !id) return;
    const t = editTitle.trim();
    if (t && t !== sessions.find((x) => x.id === id)?.title) onRename(id, t);
  };
  const confirmDelete = () => {
    if (!deleteTarget) return;
    onDelete(deleteTarget.id);
    setDeleteTarget(null);
  };

  const renderRow = (s: SessionMeta) => {
    // 内联重命名：本行标题换成输入框，聚焦时全选，失焦即保存。
    if (editingId === s.id) {
      return (
        <div key={s.id} className="flex items-center gap-2 rounded-md bg-accent px-2 py-1.5">
          <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            ref={editInputRef}
            value={editTitle}
            onChange={(e) => setEditTitle(e.target.value)}
            onBlur={commitEdit}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitEdit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                skipSaveRef.current = true;
                setEditingId(null);
              }
            }}
            className="min-w-0 flex-1 rounded border bg-background px-1 py-0.5 text-sm outline-none focus:ring-1 focus:ring-ring"
          />
        </div>
      );
    }

    return (
      <div
        key={s.id}
        className={cn("group flex items-center rounded-md hover:bg-accent", activeId === s.id && "bg-accent")}
      >
        <button
          onClick={() => onSwitch(s.id)}
          className="min-w-0 flex-1 px-2 py-1.5 text-left text-sm"
          title={s.title}
        >
          <span className="flex items-center gap-2">
            <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{s.title}</span>
          </span>
          <span className="block truncate pl-6 text-[11px] text-muted-foreground">
            {s.workspace ? s.workspace : fmtTime(s.lastActiveAt)}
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
              <DropdownMenuItem onSelect={() => onPin(s.id, !s.pinned)}>
                {s.pinned ? <PinOff /> : <Pin />}
                {s.pinned ? "取消置顶" : "置顶"}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => startRename(s)}>
                <Pencil />
                重命名
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => setDeleteTarget(s)}>
                <Trash2 />
                删除
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    );
  };

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r bg-sidebar text-sidebar-foreground">
      <div className="flex items-center gap-2 border-b p-3">
        <span className="text-sm font-semibold">会话</span>
        <Button size="sm" className="ml-auto" onClick={() => setOpen(true)}>
          <Plus />
          新建
        </Button>
      </div>
      <nav className="flex-1 space-y-0.5 overflow-y-auto p-2">
        {sessions.length === 0 && (
          <p className="px-2 py-6 text-center text-xs text-muted-foreground">还没有会话，点「新建」开始</p>
        )}

        {pinned.length > 0 && (
          <SessionGroup
            label={`置顶`}
            count={pinned.length}
            collapsed={!!collapsed[PINNED_KEY]}
            onToggle={() => toggleGroup(PINNED_KEY)}
          >
            {pinned.map(renderRow)}
          </SessionGroup>
        )}

        {groups.map((g) => (
          <SessionGroup
            key={g.key}
            label={g.label}
            title={g.key || undefined}
            count={g.items.length}
            collapsed={!!collapsed[g.key]}
            onToggle={() => toggleGroup(g.key)}
          >
            {g.items.map(renderRow)}
          </SessionGroup>
        ))}
      </nav>
      <div className="flex items-center gap-2 border-t p-2.5 text-xs text-muted-foreground">
        <span
          className={cn(
            "size-2 rounded-full",
            conn === "connected" ? "bg-emerald-500" : conn === "connecting" ? "bg-amber-400" : "bg-red-500",
          )}
        />
        <span className="min-w-0 flex-1 truncate">
          {conn === "connected" ? "core 已连接" : conn === "connecting" ? "连接中…" : "连接断开，重试中…"}
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="size-6" aria-label="切换主题" title="主题">
              {theme === "dark" ? (
                <Moon className="size-3.5" />
              ) : theme === "light" ? (
                <Sun className="size-3.5" />
              ) : (
                <Monitor className="size-3.5" />
              )}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-32">
            <DropdownMenuItem onSelect={() => onThemeChange("system")}>
              <Monitor />
              跟随系统
              {theme === "system" && <Check className="ml-auto size-3.5" />}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onThemeChange("light")}>
              <Sun />
              浅色
              {theme === "light" && <Check className="ml-auto size-3.5" />}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onThemeChange("dark")}>
              <Moon />
              深色
              {theme === "dark" && <Check className="ml-auto size-3.5" />}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          variant="ghost"
          size="icon"
          className="size-6"
          onClick={onOpenSettings}
          aria-label="设置"
        >
          <Settings className="size-3.5" />
        </Button>
      </div>

      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) setWorkspace("");
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>新建会话</DialogTitle>
            <DialogDescription>工作区目录决定工具沙箱边界（写入仅限其内）；留空则用 core 进程的当前目录。</DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2">
            <Input
              autoFocus
              value={workspace}
              onChange={(e) => setWorkspace(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") confirmNew();
              }}
              placeholder="工作区目录（可选）"
              className="min-w-0 flex-1"
            />
            {inTauri && (
              <Button variant="outline" onClick={() => void pickWorkspace()}>
                <FolderOpen />
                选择…
              </Button>
            )}
          </div>
          {pickError && (
            <p className="text-xs text-destructive">无法打开目录选择器：{pickError}</p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button onClick={confirmNew}>创建</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!deleteTarget} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除会话</DialogTitle>
            <DialogDescription>
              确定删除「{deleteTarget?.title}」吗？该会话的对话记录会一并删除，且不可恢复。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button variant="destructive" onClick={confirmDelete}>
              删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </aside>
  );
}

/**
 * 可折叠的分组外壳（置顶 / 各工作区共用）。
 */
function SessionGroup(props: {
  label: string;
  title?: string;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const { label, title, count, collapsed, onToggle, children } = props;
  return (
    <div>
      <button
        onClick={onToggle}
        title={title}
        className="flex w-full items-center gap-1 rounded px-1.5 py-1 text-[11px] font-medium tracking-wide text-muted-foreground hover:text-foreground"
      >
        {collapsed ? <ChevronRight className="size-3.5 shrink-0" /> : <ChevronDown className="size-3.5 shrink-0" />}
        <span className="truncate">{label}</span>
        <span className="ml-auto tabular-nums">{count}</span>
      </button>
      {!collapsed && <div className="space-y-0.5">{children}</div>}
    </div>
  );
}
