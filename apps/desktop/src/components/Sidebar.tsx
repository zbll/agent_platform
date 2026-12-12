import { useMemo, useState } from "react";
import { Plus, Settings } from "lucide-react";
import type { SessionMeta } from "@agent-platform/shared";
import type { ConnectionState } from "@/hooks/useAgent";
import type { ThemePreference } from "@/hooks/useTheme";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DeleteSessionDialog } from "@/components/sidebar/DeleteSessionDialog";
import { NewSessionDialog } from "@/components/sidebar/NewSessionDialog";
import { SessionGroup } from "@/components/sidebar/SessionGroup";
import { SessionRow } from "@/components/sidebar/SessionRow";
import { ThemeMenu } from "@/components/sidebar/ThemeMenu";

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

// 置顶分组在折叠状态表里的键（工作区分组用工作区路径、空串用默认键）。
const PINNED_KEY = "__pinned__";
const DEFAULT_WS_KEY = "";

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
  const [newOpen, setNewOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<SessionMeta | null>(null);

  const pinned = useMemo(() => sessions.filter((s) => s.pinned), [sessions]);
  const groups = useMemo(() => groupByWorkspace(sessions.filter((s) => !s.pinned)), [sessions]);

  const toggleGroup = (key: string) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));

  const startRename = (session: SessionMeta) => {
    setEditingId(session.id);
    setEditTitle(session.title);
  };

  const commitRename = () => {
    const id = editingId;
    if (!id) return;
    const title = editTitle.trim();
    setEditingId(null);
    if (title && title !== sessions.find((s) => s.id === id)?.title) onRename(id, title);
  };

  const confirmDelete = () => {
    if (!deleteTarget) return;
    onDelete(deleteTarget.id);
    setDeleteTarget(null);
  };

  const renderRow = (session: SessionMeta) => (
    <SessionRow
      key={session.id}
      session={session}
      active={activeId === session.id}
      editing={editingId === session.id}
      editTitle={editTitle}
      onSwitch={onSwitch}
      onStartRename={startRename}
      onEditTitleChange={setEditTitle}
      onCommitRename={commitRename}
      onCancelRename={() => setEditingId(null)}
      onPin={onPin}
      onDelete={setDeleteTarget}
    />
  );

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r bg-sidebar text-sidebar-foreground">
      <div className="flex items-center gap-2 border-b p-3">
        <span className="text-sm font-semibold">会话</span>
        <Button size="sm" className="ml-auto" onClick={() => setNewOpen(true)}>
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
            label="置顶"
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
        <ThemeMenu theme={theme} onChange={onThemeChange} />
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

      <NewSessionDialog open={newOpen} onOpenChange={setNewOpen} onCreate={onNew} />
      <DeleteSessionDialog
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />
    </aside>
  );
}
