import { Pencil, Plus } from "lucide-react";
import type { SkillInfo } from "@agent-platform/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

/**
 * 技能面板：已保存 skill 列表（编辑入口）+ 新建按钮。
 *
 * 点「新建」/「编辑」在二级弹窗（SkillEditDialog）里填名字与 SKILL.md 正文。
 * skill 被注册成工具 `skill_<name>`；模型调用它才拿到全文，常驻只有一行 description。
 */
export function SkillPane(props: {
  skills: SkillInfo[];
  busy: boolean;
  onEdit: (name: string) => void;
  onAdd: () => void;
}) {
  const { skills, busy, onEdit, onAdd } = props;
  return (
    <div className="space-y-2">
      {skills.length === 0 && (
        <p className="text-[11px] text-muted-foreground">
          尚未创建技能。技能是给 agent 的操作手册，点「新建技能」添加。
        </p>
      )}
      {skills.map((s) => (
        <div key={s.name} className="flex min-w-0 items-center gap-2 rounded-md border px-2.5 py-1.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate font-mono text-sm font-medium" title={s.name}>
                {s.name}
              </span>
              {s.builtin && <Badge variant="outline">内置</Badge>}
            </div>
            <div className="truncate text-[11px] text-muted-foreground" title={s.description}>
              {s.description}
            </div>
          </div>
          <Button
            size="icon-sm"
            variant="secondary"
            onClick={() => onEdit(s.name)}
            disabled={busy}
            aria-label="编辑"
            title={s.builtin ? "查看" : "编辑"}
          >
            <Pencil />
          </Button>
        </div>
      ))}
      <Button variant="outline" size="sm" onClick={onAdd} disabled={busy}>
        <Plus />
        新建技能
      </Button>
    </div>
  );
}
