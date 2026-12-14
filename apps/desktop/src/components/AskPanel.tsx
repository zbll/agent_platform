import { useEffect, useState } from "react";
import type { PendingAction } from "@agent-platform/shared";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface AskPanelProps {
  action: PendingAction | null;
  /** 用户作答后回传文本，core 以 ask_user 决策恢复图。 */
  onAnswer: (text: string) => void;
}

/**
 * 澄清抽屉：ask_user 挂起时展示问题与作答框。
 */
export function AskPanel({ action, onAnswer }: AskPanelProps) {
  const [text, setText] = useState("");
  const open = action?.kind === "ask_user";
  const question = open && "question" in action! ? action.question : "";
  const options = open && "options" in action! ? action.options : undefined;

  // biome-ignore lint/correctness/useExhaustiveDependencies: action 只作"新问题到达"的触发器，回调体内不需要读它
  useEffect(() => {
    setText("");
  }, [action]);

  const submit = () => {
    const t = text.trim();
    if (!t) return;
    onAnswer(t);
  };

  return (
    <Dialog open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>需要你补充信息</DialogTitle>
          <DialogDescription>agent 想先确认一些细节再继续。</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <p className="whitespace-pre-wrap rounded-md border bg-muted p-2.5 text-sm">{question}</p>
          {options && options.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {options.map((o) => (
                <Button key={o} size="sm" variant="outline" onClick={() => onAnswer(o)}>
                  {o}
                </Button>
              ))}
            </div>
          )}
          <Textarea
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="输入你的回答…"
          />
        </div>
        <DialogFooter>
          <Button onClick={submit} disabled={!text.trim()}>
            提交回答
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
