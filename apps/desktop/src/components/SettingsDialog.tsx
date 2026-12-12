import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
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
import type { McpServerConfig, McpServerInfo, ProviderConfig } from "@agent-platform/shared";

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

/** 设置页里一行 MCP server 的编辑形态。 */
interface ServerRow {
  key: string;
  name: string;
  command: string;
  args: string;
  status?: "connected" | "error";
  tools: number;
  error?: string;
}

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  getConfig: () => Promise<ProviderConfig>;
  saveConfig: (input: SettingsInput) => Promise<ProviderConfig>;
  checkConfig: () => Promise<{ ok: boolean; message: string }>;
  getMcp: () => Promise<McpServerInfo[]>;
  saveMcp: (servers: Record<string, McpServerConfig>) => Promise<McpServerInfo[]>;
}

/** 设置页：模型 provider + MCP 服务，均保存即生效。 */
export function SettingsDialog(props: SettingsDialogProps) {
  const { open, onOpenChange, getConfig, saveConfig, checkConfig, getMcp, saveMcp } = props;
  const [provider, setProvider] = useState("mock");
  const [model, setModel] = useState("mock-default");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKeyEnv, setApiKeyEnv] = useState("AGENT_API_KEY");
  const [apiKey, setApiKey] = useState("");
  const [keySet, setKeySet] = useState(false);
  const [rows, setRows] = useState<ServerRow[]>([]);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // 打开时预填模型配置与 MCP 服务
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
    getMcp()
      .then((list) => {
        if (!alive) return;
        setRows(
          list.map((s) => ({
            key: s.name,
            name: s.name,
            command: s.config?.command ?? "",
            args: (s.config?.args ?? []).join(" "),
            status: s.status,
            tools: s.tools,
            error: s.error,
          })),
        );
      })
      .catch((e) => alive && setNotice({ kind: "err", text: (e as Error).message }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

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
      const hint =
        c.provider === "mock" || c.provider === "ollama"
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

  const patchRow = (key: string, patch: Partial<ServerRow>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const doSaveMcp = async () => {
    const names = new Set<string>();
    for (const r of rows) {
      const name = r.name.trim();
      if (!name) continue; // 空名称行视为未填写，忽略
      if (!r.command.trim()) {
        setNotice({ kind: "err", text: `MCP 服务「${name}」缺少命令` });
        return;
      }
      if (names.has(name)) {
        setNotice({ kind: "err", text: `MCP 服务名重复：${name}` });
        return;
      }
      names.add(name);
    }
    const servers: Record<string, McpServerConfig> = {};
    for (const r of rows) {
      const name = r.name.trim();
      if (!name) continue;
      const args = r.args.trim();
      servers[name] = {
        type: "stdio",
        command: r.command.trim(),
        args: args ? args.split(/\s+/).filter(Boolean) : undefined,
      };
    }
    setBusy(true);
    setNotice(null);
    try {
      const list = await saveMcp(servers);
      setRows(
        list.map((s) => ({
          key: s.name,
          name: s.name,
          command: s.config?.command ?? "",
          args: (s.config?.args ?? []).join(" "),
          status: s.status,
          tools: s.tools,
          error: s.error,
        })),
      );
      const errors = list.filter((s) => s.status === "error");
      setNotice({
        kind: errors.length ? "err" : "ok",
        text: errors.length
          ? `已保存；${list.length - errors.length} 个连接成功，失败: ${errors.map((e) => `${e.name}(${e.error})`).join("、")}`
          : `已保存并重连：${list.map((s) => `${s.name}(${s.tools} 个工具)`).join("、")}`,
      });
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
          <DialogTitle>设置</DialogTitle>
          <DialogDescription>模型与 MCP 服务，保存后即时生效（有任务运行时会拒绝保存）。</DialogDescription>
        </DialogHeader>

        <div className="max-h-[55vh] space-y-5 overflow-y-auto pr-1">
          {/* 模型配置 */}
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
          </div>

          {/* MCP 服务 */}
          <div className="space-y-2 pt-1">
            <span className="block text-xs font-medium text-muted-foreground">MCP 服务（stdio）</span>
            {rows.length === 0 && (
              <p className="text-[11px] text-muted-foreground">尚未配置 MCP server，点「添加服务」。</p>
            )}
            {rows.map((r) => (
              <div key={r.key} className="space-y-1.5 rounded-md border p-2">
                <div className="flex items-center gap-2">
                  <Input
                    value={r.name}
                    onChange={(e) => patchRow(r.key, { name: e.target.value })}
                    placeholder="名称（如 echo）"
                    className="h-7 w-28 shrink-0 text-xs"
                  />
                  <Input
                    value={r.command}
                    onChange={(e) => patchRow(r.key, { command: e.target.value })}
                    placeholder="命令（如 bun）"
                    className="h-7 min-w-0 flex-1 text-xs"
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7 shrink-0"
                    onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                    aria-label={`删除 ${r.name || "服务"}`}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
                <Input
                  value={r.args}
                  onChange={(e) => patchRow(r.key, { args: e.target.value })}
                  placeholder="参数（空格分隔，可选，如 run --cwd apps/core script/mcp-echo.mjs）"
                  className="h-7 text-xs"
                />
                {r.status === "error" && <p className="text-[11px] text-red-600">连接失败：{r.error}</p>}
                {r.status === "connected" && (
                  <p className="text-[11px] text-emerald-600">已连接 · {r.tools} 个工具</p>
                )}
              </div>
            ))}
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  setRows((rs) => [
                    ...rs,
                    { key: `new-${Date.now()}`, name: "", command: "", args: "", tools: 0 },
                  ])
                }
              >
                <Plus />
                添加服务
              </Button>
              <Button variant="secondary" size="sm" onClick={doSaveMcp} disabled={busy}>
                保存 MCP 并重连
              </Button>
            </div>
          </div>

          {notice && (
            <p className={cn("text-xs", notice.kind === "ok" ? "text-emerald-600" : "text-red-600")}>
              {notice.text}
            </p>
          )}
        </div>

        <DialogFooter className="flex items-center justify-end gap-2 pt-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            关闭
          </Button>
          <Button onClick={doSave} disabled={busy}>
            {busy ? "处理中…" : "保存模型"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}