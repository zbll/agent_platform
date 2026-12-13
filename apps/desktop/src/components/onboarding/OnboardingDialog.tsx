import { useState } from "react";
import { FolderOpen, Sparkles } from "lucide-react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type { ProviderConfig, ProviderProfile } from "@agent-platform/shared";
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
import { PROVIDERS, field } from "@/components/settings/types";
import {
  ONBOARDING_PROFILE_NAME,
  onboardingKeys,
  onboardingProfile,
  validateOnboarding,
} from "./onboarding";
import { defaultWorkspace, setDefaultWorkspace } from "@/lib/preferences";

const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

interface OnboardingDialogProps {
  open: boolean;
  saveProfiles: (input: {
    profiles: ProviderProfile[];
    active: string;
    keys?: Record<string, string>;
  }) => Promise<ProviderConfig>;
  /** 保存成功后调用；workspace 为用户选择/填写的目录。 */
  onComplete: (workspace?: string) => void;
  /** 用户选择稍后配置。 */
  onSkip: () => void;
}

/**
 * 首次启动引导：配置 provider / Key / 模型与默认工作区，保存后直接开始使用。
 */
export function OnboardingDialog({ open, saveProfiles, onComplete, onSkip }: OnboardingDialogProps) {
  const [provider, setProvider] = useState("openai-compatible");
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [workspace, setWorkspace] = useState(defaultWorkspace);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const modelPlaceholder =
    provider === "anthropic"
      ? "claude-sonnet-5-5"
      : provider === "ollama"
        ? "llama3.1"
        : "deepseek-chat";
  const baseUrlPlaceholder =
    provider === "anthropic"
      ? "https://api.anthropic.com"
      : provider === "ollama"
        ? "http://127.0.0.1:11434"
        : "https://api.deepseek.com";

  const pickWorkspace = async () => {
    setError(null);
    try {
      const chosen = await openDialog({ directory: true, multiple: false, title: "选择默认工作区" });
      if (typeof chosen === "string" && chosen) setWorkspace(chosen);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const submit = async () => {
    const input = { provider, model, baseUrl, apiKey, workspace };
    const invalid = validateOnboarding(input);
    if (invalid) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await saveProfiles({
        profiles: [onboardingProfile(input)],
        active: ONBOARDING_PROFILE_NAME,
        keys: onboardingKeys(input),
      });
      setDefaultWorkspace(workspace);
      onComplete(workspace.trim() || undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onSkip();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="size-4" />
            欢迎使用 Agent Platform
          </DialogTitle>
          <DialogDescription>
            先连接一个模型，并选择默认工作区。所有配置都保存在本机，API Key 加密落盘。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <label htmlFor="onboarding-provider" className="block space-y-1">
            <span className="text-xs text-muted-foreground">模型服务</span>
            <select
              id="onboarding-provider"
              className={`${field} w-full`}
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
            >
              {PROVIDERS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>

          <label htmlFor="onboarding-base-url" className="block space-y-1">
            <span className="text-xs text-muted-foreground">
              Base URL{provider === "openai-compatible" ? "（必填）" : "（可选）"}
            </span>
            <Input
              id="onboarding-base-url"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder={baseUrlPlaceholder}
            />
          </label>

          {provider !== "ollama" && (
            <label htmlFor="onboarding-key" className="block space-y-1">
              <span className="text-xs text-muted-foreground">
                API Key{provider === "openai-compatible" ? "（本地端点可留空）" : ""}
              </span>
              <Input
                id="onboarding-key"
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-..."
              />
            </label>
          )}

          <label htmlFor="onboarding-model" className="block space-y-1">
            <span className="text-xs text-muted-foreground">模型名</span>
            <Input
              id="onboarding-model"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={modelPlaceholder}
            />
          </label>

          <div className="block space-y-1">
            <span className="text-xs text-muted-foreground">默认工作区（可选）</span>
            <div className="flex items-center gap-2">
              <Input
                value={workspace}
                onChange={(e) => setWorkspace(e.target.value)}
                placeholder="留空则使用 core 当前目录"
                className="min-w-0 flex-1"
              />
              {inTauri && (
                <Button variant="outline" onClick={() => void pickWorkspace()} disabled={busy}>
                  <FolderOpen />
                  选择…
                </Button>
              )}
            </div>
          </div>

          {error && <p className="text-sm text-red-600">{error}</p>}
        </div>

        <DialogFooter className="flex items-center gap-2">
          <Button variant="ghost" onClick={onSkip} disabled={busy} className="mr-auto">
            稍后配置
          </Button>
          <Button onClick={() => void submit()} disabled={busy}>
            {busy ? "保存中…" : "开始使用"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
