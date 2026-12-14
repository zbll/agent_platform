import { useEffect, useState } from "react";
import type { ModelListResult } from "@agent-platform/shared";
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
import { cn } from "@/lib/utils";
import { PROVIDERS, field, type ProfileEditState, type ProfileRow } from "./types";

interface ProfileEditDialogProps {
  profileEdit: ProfileEditState | null;
  canDelete: boolean;
  busy: boolean;
  listModels: (params: {
    provider: string;
    baseUrl?: string;
    profileName?: string;
    apiKey?: string;
  }) => Promise<ModelListResult>;
  onPatchDraft: (patch: Partial<ProfileRow>) => void;
  onApiKeyChange: (value: string) => void;
  onSave: () => void;
  onDelete: () => void;
  onClose: () => void;
}

/**
 * 二级弹窗：编辑/新建一个 provider 配置档（模型名不在此配置）。
 */
export function ProfileEditDialog(props: ProfileEditDialogProps) {
  const { profileEdit, canDelete, busy, listModels, onPatchDraft, onApiKeyChange, onSave, onDelete, onClose } = props;
  const [checking, setChecking] = useState(false);
  const [checkMsg, setCheckMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // 切换编辑目标时清空上次的检查结果
  // biome-ignore lint/correctness/useExhaustiveDependencies: profileEdit 只作"切换编辑目标"的触发器
  useEffect(() => {
    setCheckMsg(null);
  }, [profileEdit]);

  // 用输入框中的新 key（若有）或已保存的 key 拉一次模型列表，校验凭据。
  const doCheck = async () => {
    if (!profileEdit) return;
    setChecking(true);
    setCheckMsg(null);
    try {
      const name = profileEdit.draft.name.trim();
      const r = await listModels({
        provider: profileEdit.draft.provider,
        baseUrl: profileEdit.draft.baseUrl.trim() || undefined,
        profileName: name || undefined,
        // 输入框里填了新 key 时优先校验它（尚未保存也能检查）；否则用已保存的 key。
        apiKey: profileEdit.apiKey.trim() || undefined,
      });
      setCheckMsg(
        r.error
          ? { kind: "err", text: `检查失败：${r.error}` }
          : { kind: "ok", text: `连接正常，可用模型 ${r.models.length} 个` },
      );
    } catch (e) {
      setCheckMsg({ kind: "err", text: (e as Error).message });
    } finally {
      setChecking(false);
    }
  };

  return (
    <Dialog open={!!profileEdit} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{profileEdit && profileEdit.index >= 0 ? "编辑模型配置" : "新建模型配置"}</DialogTitle>
          <DialogDescription>一个命名配置档，保存后可随时在上方列表切换生效。</DialogDescription>
        </DialogHeader>
        {profileEdit && (
          <div className="space-y-3">
            <label htmlFor="profile-name" className="block space-y-1">
              <span className="text-xs text-muted-foreground">名称</span>
              <Input
                id="profile-name"
                value={profileEdit.draft.name}
                onChange={(e) => onPatchDraft({ name: e.target.value })}
                placeholder="如 deepseek / ollama"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-muted-foreground">Provider</span>
              <select
                value={profileEdit.draft.provider}
                onChange={(e) => onPatchDraft({ provider: e.target.value })}
                className={cn(field, "w-full cursor-pointer")}
              >
                {PROVIDERS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
              <span className="block text-[11px] text-muted-foreground">
                {PROVIDERS.find((p) => p.value === profileEdit.draft.provider)?.hint}
              </span>
            </label>
            <p className="text-[11px] text-muted-foreground">模型名不在此配置：保存后在聊天输入框右下角展开选择。</p>
            <label htmlFor="profile-base-url" className="block space-y-1">
              <span className="text-xs text-muted-foreground">Base URL（OpenAI 兼容 / Ollama 可填）</span>
              <Input
                id="profile-base-url"
                value={profileEdit.draft.baseUrl}
                onChange={(e) => onPatchDraft({ baseUrl: e.target.value })}
                placeholder="如 https://api.deepseek.com"
              />
            </label>
            <div className="space-y-1">
              <span className="block text-xs text-muted-foreground">API Key（加密保存；留空则不修改）</span>
              <div className="flex gap-2">
                <Input
                  type="password"
                  value={profileEdit.apiKey}
                  onChange={(e) => onApiKeyChange(e.target.value)}
                  placeholder={profileEdit.draft.hasKey ? "已保存（留空则不修改）" : "未配置"}
                  className="flex-1"
                />
                <Button variant="outline" onClick={() => void doCheck()} disabled={busy || checking}>
                  {checking ? "检查中…" : "检查凭据"}
                </Button>
              </div>
              {checkMsg && (
                <p className={cn("text-xs", checkMsg.kind === "ok" ? "text-emerald-600" : "text-red-600")}>
                  {checkMsg.text}
                </p>
              )}
            </div>
          </div>
        )}
        <DialogFooter className="flex items-center gap-2">
          {profileEdit && profileEdit.index >= 0 && canDelete && (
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
