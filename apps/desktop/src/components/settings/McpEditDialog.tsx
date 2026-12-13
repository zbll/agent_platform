import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { field, type McpDraft, type McpEditState, type McpTransport } from "./types";

interface McpEditDialogProps {
  mcpEdit: McpEditState | null;
  busy: boolean;
  onPatchDraft: (patch: Partial<McpDraft>) => void;
  onSave: () => void;
  onDelete: () => void;
  onClose: () => void;
}

const TRANSPORTS: { value: McpTransport; label: string }[] = [
  { value: "stdio", label: "stdio（本地进程）" },
  { value: "http", label: "HTTP（streamable）" },
  { value: "sse", label: "SSE（旧版远端）" },
];

/**
 * 二级弹窗：添加/编辑一个 MCP 服务（stdio / HTTP / SSE）。
 */
export function McpEditDialog(props: McpEditDialogProps) {
  const { mcpEdit, busy, onPatchDraft, onSave, onDelete, onClose } = props;
  const isStdio = mcpEdit?.draft.type === "stdio";
  return (
    <Dialog open={!!mcpEdit} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{mcpEdit && !mcpEdit.isNew ? "编辑 MCP 服务" : "添加 MCP 服务"}</DialogTitle>
          <DialogDescription>
            stdio 启动本地进程；HTTP / SSE 连接远端端点。停用后不再连接、不注册工具。
          </DialogDescription>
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
            <label htmlFor="mcp-type" className="block space-y-1">
              <span className="text-xs text-muted-foreground">传输方式</span>
              <select
                id="mcp-type"
                className={`${field} w-full`}
                value={mcpEdit.draft.type}
                onChange={(e) => onPatchDraft({ type: e.target.value as McpTransport })}
              >
                {TRANSPORTS.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
            {isStdio ? (
              <>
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
              </>
            ) : (
              <>
                <label htmlFor="mcp-url" className="block space-y-1">
                  <span className="text-xs text-muted-foreground">URL</span>
                  <Input
                    id="mcp-url"
                    value={mcpEdit.draft.url}
                    onChange={(e) => onPatchDraft({ url: e.target.value })}
                    placeholder="https://example.com/mcp"
                  />
                </label>
                <label htmlFor="mcp-headers" className="block space-y-1">
                  <span className="text-xs text-muted-foreground">请求头（每行 Key: Value）</span>
                  <Textarea
                    id="mcp-headers"
                    rows={3}
                    value={mcpEdit.draft.headers}
                    onChange={(e) => onPatchDraft({ headers: e.target.value })}
                    placeholder="Authorization: Bearer ..."
                  />
                </label>
              </>
            )}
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
