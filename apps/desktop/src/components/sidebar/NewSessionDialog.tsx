import { useEffect, useState } from "react";
import { FolderOpen } from "lucide-react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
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
import { defaultWorkspace } from "@/lib/preferences";

// 只有桌面壳内才有原生目录选择器；浏览器 dev 仍可手填。
const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

interface NewSessionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (workspace?: string) => void;
}

/**
 * 新建会话弹窗：工作区目录可手填，桌面壳内可调系统目录选择器。
 */
export function NewSessionDialog({ open, onOpenChange, onCreate }: NewSessionDialogProps) {
  const [workspace, setWorkspace] = useState("");
  const [pickError, setPickError] = useState<string | null>(null);

  // 打开时填入首次引导保存的默认工作区，关闭时清掉错误。
  useEffect(() => {
    if (open) {
      setWorkspace(defaultWorkspace());
      setPickError(null);
    }
  }, [open]);

  const confirm = () => {
    onCreate(workspace.trim() || undefined);
    onOpenChange(false);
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>新建会话</DialogTitle>
          <DialogDescription>
            工作区目录决定工具沙箱边界（写入仅限其内）；留空则用 core 进程的当前目录。
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <Input
            autoFocus
            value={workspace}
            onChange={(e) => setWorkspace(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") confirm();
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
        {pickError && <p className="text-xs text-destructive">无法打开目录选择器：{pickError}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button onClick={confirm}>创建</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
