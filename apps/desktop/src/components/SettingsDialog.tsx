import { useEffect, useState } from "react";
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
import type { ProviderConfig } from "@agent-platform/shared";

const PROVIDERS: { value: string; label: string; hint: string }[] = [
  { value: "mock", label: "mock（开发替身）", hint: "无需 key / 网络" },
  { value: "openai-compatible", label: "OpenAI 兼容（DeepSeek/豆包/通义…）", hint: "需 AGENT_API_KEY + baseURL" },
  { value: "anthropic", label: "Anthropic（Claude）", hint: "需 AGENT_API_KEY" },
  { value: "ollama", label: "Ollama（本地）", hint: "无需 key" },
];

export interface SettingsInput {
  provider: string;
  model: string;
  baseUrl?: string;
  apiKeyEnvName?: string;
  apiKey?: string;
}

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  getConfig: () => Promise<ProviderConfig>;
  saveConfig: (input: SettingsInput) => Promise<ProviderConfig>;
  checkConfig: () => Promise<{ ok: boolean; message: string }>;
}

/** 设置页：模型 provider / 模型名 / baseURL / key 环境变量 + 检查凭据 + 保存即生效。 */
export function SettingsDialog(props: SettingsDialogProps) {
  const { open, onOpenChange, getConfig, saveConfig, checkConfig } = props;
  const [provider, setProvider] = useState("mock");
  const [model, setModel] = useState("mock-default");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKeyEnv, setApiKeyEnv] = useState("AGENT_API_KEY");
  const [apiKey, setApiKey] = useState("");
  const [keySet, setKeySet] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // 打开时预填当前配置
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setNotice(null);
    getConfig()
      .then((c) => {
        if (!alive) return;
        setProvider(c.provider);
        setModel(c.model);
        setBaseUrl(c.baseUrl ?? "");
        setApiKeyEnv(c.apiKeyEnvName);
        setKeySet(c.keySet);
      })
      .catch((e) => alive && setNotice({ kind: "err", text: (e as Error).message }));
    return () => {
      alive = false;
    };
  }, [open, getConfig]);

  const doCheck = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const r = await checkConfig();
      setNotice({ kind: r.ok ? "ok" : "err", text: r.message });
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const doSave = async () => {
    if (!model.trim()) {
      setNotice({ kind: "err", text: "模型名不能为空" });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const c = await saveConfig({
        provider,
        model: model.trim(),
        baseUrl: baseUrl.trim() || undefined,
        apiKeyEnvName: apiKeyEnv.trim() || undefined,
        apiKey: apiKey || undefined,
      });
      const hint = c.provider === "mock" || c.provider === "ollama"
        ? "已保存并即时生效（该 provider 不校验凭据）"
        : c.keySet
          ? "已保存并即时生效"
          : "已保存并即时生效，但 key 尚未配置（见凭据检查）";
      setNotice({ kind: "ok", text: hint });
      setKeySet(c.keySet);
      setApiKey("");
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const field = "h-8 rounded-md border border-input bg-background px-2.5 text-sm outline-none focus:border-ring focus:ring-2 focus:ring-ring/50";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>模型设置</DialogTitle>
          <DialogDescription>切换模型提供方与默认模型，保存后即时生效（有任务运行时会拒绝保存）。</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">Provider</span>
            <select
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
              className={cn(field, "w-full cursor-pointer")}
            >
              {PROVIDERS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
            <span className="block text-[11px] text-muted-foreground">
              {PROVIDERS.find((p) => p.value === provider)?.hint}
            </span>
          </label>

          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">模型名</span>
            <Input value={model} onChange={(e) => setModel(e.target.value)} placeholder="如 deepseek-chat / claude-sonnet-5-5 / mock-default" />
          </label>

          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">Base URL（OpenAI 兼容 / Ollama 可填）</span>
            <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="如 https://api.deepseek.com" />
          </label>

          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">API Key 环境变量名</span>
            <Input value={apiKeyEnv} onChange={(e) => setApiKeyEnv(e.target.value)} placeholder="AGENT_API_KEY" />
          </label>

          <div className="space-y-1">
            <span className="block text-xs text-muted-foreground">API Key（可选，仅注入本次运行，不写入磁盘）</span>
            <div className="flex gap-2">
              <Input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={keySet ? "已配置（环境变量）" : "未配置"} className="flex-1" />
              <Button variant="outline" onClick={doCheck} disabled={busy}>
                检查凭据
              </Button>
            </div>
          </div>

          {notice && (
            <p className={cn("text-xs", notice.kind === "ok" ? "text-emerald-600" : "text-red-600")}>
              {notice.text}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            关闭
          </Button>
          <Button onClick={doSave} disabled={busy}>
            {busy ? "处理中…" : "保存并应用"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}