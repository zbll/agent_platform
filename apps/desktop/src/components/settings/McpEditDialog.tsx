import { Trash2 } from "lucide-react";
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
import type { McpDraft, McpEditState } from "./types";

interface McpEditDialogProps {
  mcpEdit: McpEditState | null;
  busy: boolean;
  onPatchDraft: (patch: Partial<McpDraft>) => void;
  onSave: () => void;
  onDelete: () => void;
  onClose: () => void;
}

/**
 * 二级弹窗：添加/编辑一个 MCP stdio 服务。
 */
export function McpEditDialog(props: McpEditDialogProps) {
  const { mcpEdit, busy, onPatchDraft, onSave, onDelete, onClose } = props;
  return (
    <Dialog open={!!mcpEdit} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{mcpEdit && !mcpEdit.isNew ? "编辑 MCP 服务" : "添加 MCP 服务"}</DialogTitle>
          <DialogDescription>stdio 服务；停用后不再连接、不注册工具。</DialogDescription>
        </DialogHeader>
        {mcpEdit && (
          <div className="space-y-3">
            <label htmlFor="mcp-name" className="block space-y-1">
              <span className="text-xs text-muted-foreground">名称</span>
              <Input
                id="mcp-name"
                value={mcpEdit.draft.name}
                onChange={(e) => onPatchDraft({ name: e.target.value })}
                placeholder="如 filesystem"
              />
            </label>
            <label htmlFor="mcp-command" className="block space-y-1">
              <span className="text-xs text-muted-foreground">命令</span>
              <Input
                id="mcp-command"
                value={mcpEdit.draft.command}
                onChange={(e) => onPatchDraft({ command: e.target.value })}
                placeholder="如 npx"
              />
            </label>
            <label htmlFor="mcp-args" className="block space-y-1">
              <span className="text-xs text-muted-foreground">参数（空格分隔）</span>
              <Input
                id="mcp-args"
                value={mcpEdit.draft.args}
                onChange={(e) => onPatchDraft({ args: e.target.value })}
                placeholder="-y @modelcontextprotocol/server-filesystem C:/path"
              />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={mcpEdit.draft.enabled}
                onChange={(e) => onPatchDraft({ enabled: e.target.checked })}
              />
              启用该服务
            </label>
          </div>
        )}
        <DialogFooter className="flex items-center gap-2">
          {mcpEdit && !mcpEdit.isNew && (
            <Button variant="destructive" onClick={onDelete} disabled={busy} className="mr-auto">
              <Trash2 />
              删除
            </Button>
          )}
          <Button variant="outline" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button onClick={onSave} disabled={busy}>
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
