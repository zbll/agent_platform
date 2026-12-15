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
import { field, type SkillEditState } from "./types";

interface SkillEditDialogProps {
  skillEdit: SkillEditState | null;
  busy: boolean;
  onPatchDraft: (patch: Partial<SkillEditState>) => void;
  onSave: () => void;
  onDelete: () => void;
  onClose: () => void;
}

/**
 * 二级弹窗：新建 / 编辑一个技能（名字 + SKILL.md 正文）。
 */
export function SkillEditDialog(props: SkillEditDialogProps) {
  const { skillEdit, busy, onPatchDraft, onSave, onDelete, onClose } = props;
  const readOnly = Boolean(skillEdit?.builtin);
  const title = !skillEdit ? "技能" : skillEdit.builtin ? "查看技能" : skillEdit.isNew ? "新建技能" : "编辑技能";
  return (
    <Dialog open={!!skillEdit} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {readOnly
              ? "内置技能，只读。"
              : "技能是一段可复用的操作手册，模型按需调用时才把全文放进上下文。"}
          </DialogDescription>
        </DialogHeader>
        {skillEdit && (
          <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
            <label htmlFor="skill-name" className="block space-y-1">
              <span className="text-xs text-muted-foreground">技能名（小写字母 / 数字 / 连字符 -，≤64 字符）</span>
              <Input
                id="skill-name"
                value={skillEdit.name}
                onChange={(e) => onPatchDraft({ name: e.target.value })}
                disabled={busy || readOnly || !skillEdit.isNew}
                placeholder="meeting-notes"
                autoComplete="off"
              />
              {!readOnly && !skillEdit.isNew && (
                <span className="block text-[11px] text-muted-foreground">技能名创建后不可修改</span>
              )}
            </label>
            <label htmlFor="skill-content" className="block space-y-1">
              <span className="text-xs text-muted-foreground">操作手册（SKILL.md 正文）</span>
              <Textarea
                id="skill-content"
                value={skillEdit.content}
                onChange={(e) => onPatchDraft({ content: e.target.value })}
                disabled={busy || readOnly}
                rows={10}
                placeholder={"---\nname: meeting-notes\ndescription: 整理会议纪要。当用户提供会议内容想整理成纪要时使用。\n---\n\n## 步骤\n1. ...\n2. ..."}
                className={`${field} h-64 w-full resize-none overflow-y-auto font-mono text-xs leading-5`}
              />
              {!readOnly && (
                <span className="block text-[11px] text-muted-foreground">
                  frontmatter 声明 name 与 description（触发的唯一依据，写清做什么 + 什么时候用）；正文写清步骤、用哪些工具、产出格式。
                </span>
              )}
            </label>
          </div>
        )}
        <DialogFooter className="flex items-center gap-2">
          {skillEdit && !skillEdit.isNew && !readOnly && (
            <Button variant="destructive" onClick={onDelete} disabled={busy} className="mr-auto">
              <Trash2 />
              删除
            </Button>
          )}
          {readOnly ? (
            <Button onClick={onClose} disabled={busy}>
              关闭
            </Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose} disabled={busy}>
                取消
              </Button>
              <Button onClick={onSave} disabled={busy}>
                保存
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
