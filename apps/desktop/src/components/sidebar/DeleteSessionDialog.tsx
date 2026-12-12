import type { SessionMeta } from "@agent-platform/shared";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface DeleteSessionDialogProps {
  target: SessionMeta | null;
  onClose: () => void;
  onConfirm: (sessionId: string) => void;
}

/**
 * 删除会话确认弹窗（对话记录一并删除且不可恢复）。
 */
export function DeleteSessionDialog({ target, onClose, onConfirm }: DeleteSessionDialogProps) {
  return (
    <Dialog open={!!target} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>删除会话</DialogTitle>
          <DialogDescription>
            确定删除「{target?.title}」吗？该会话的对话记录会一并删除，且不可恢复。
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              if (target) onConfirm(target.id);
            }}
          >
            删除
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
