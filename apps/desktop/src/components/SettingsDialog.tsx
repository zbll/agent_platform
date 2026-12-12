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
import type { McpServerConfig, McpServerInfo, ProviderConfig, ProviderProfile } from "@agent-platform/shared";

const PROVIDERS: { value: string; label: string; hint: string }[] = [
  { value: "mock", label: "mock（开发替身）", hint: "无需 key / 网络" },
  { value: "openai-compatible", label: "OpenAI 兼容（DeepSeek/豆包/通义…）", hint: "需 key + baseURL" },
  { value: "anthropic", label: "Anthropic（Claude）", hint: "需 key" },
  { value: "ollama", label: "Ollama（本地）", hint: "无需 key" },
];

/** 设置页里一条 provider 配置档的编辑形态（字段全用字符串便于 Input 绑定）。 */
interface ProfileRow {
  name: string;
  provider: string;
  model: string;
  baseUrl: string;
  apiKeyEnvName: string;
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
  saveProfiles: (input: { profiles: ProviderProfile[]; active: string; apiKey?: string }) => Promise<ProviderConfig>;
  checkConfig: () => Promise<{ ok: boolean; message: string }>;
  listModels: (params: {
    provider: string;
    baseUrl?: string;
    apiKeyEnvName?: string;
    apiKey?: string;
  }) => Promise<{ models: string[]; error?: string }>;
  getMcp: () => Promise<McpServerInfo[]>;
  saveMcp: (servers: Record<string, McpServerConfig>) => Promise<McpServerInfo[]>;
}

const field =
  "h-8 rounded-md border border-input bg-background px-2.5 text-sm outline-none focus:border-ring focus:ring-2 focus:ring-ring/50";

/** 设置页：多套 provider 配置档（可切换）+ MCP 服务，保存即生效。 */
export function SettingsDialog(props: SettingsDialogProps) {
  const { open, onOpenChange, getConfig, saveProfiles, checkConfig, listModels, getMcp, saveMcp } = props;
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [editIndex, setEditIndex] = useState(0);
  const [activeName, setActiveName] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [keySet, setKeySet] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [rows, setRows] = useState<ServerRow[]>([]);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const cur = profiles[editIndex];

  /** 从 Base URL 拉取模型列表（默认按当前编辑的配置档）。失败只提示，不影响手输。 */
  const fetchModels = async (
    p = cur?.provider ?? "mock",
    b = cur?.baseUrl ?? "",
    key = apiKey,
    envName = cur?.apiKeyEnvName ?? "AGENT_API_KEY",
  ) => {
    setModelsLoading(true);
    setModelsError(null);
    try {
      const r = await listModels({
        provider: p,
        baseUrl: b.trim() || undefined,
        apiKey: key || undefined,
        apiKeyEnvName: envName.trim() || undefined,
      });
      setModels(r.models);
      setModelsError(r.error ?? null);
    } catch (e) {
      setModelsError((e as Error).message);
    } finally {
      setModelsLoading(false);
    }
  };

  // 打开时预填配置档与 MCP 服务
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setNotice(null);
    setApiKey("");
    getConfig()
      .then((c) => {
        if (!alive) return;
        const list: ProfileRow[] = (
          c.profiles && c.profiles.length > 0
            ? c.profiles
            : [
                {
                  name: c.activeName ?? "default",
                  provider: c.provider,
                  model: c.model,
                  baseUrl: c.baseUrl,
                  apiKeyEnvName: c.apiKeyEnvName,
                },
              ]
        ).map((p) => ({
          name: p.name,
          provider: p.provider,
          model: p.model,
          baseUrl: p.baseUrl ?? "",
          apiKeyEnvName: p.apiKeyEnvName ?? "AGENT_API_KEY",
        }));
        const idx = Math.max(0, list.findIndex((r) => r.name === c.activeName));
        setProfiles(list);
        setEditIndex(idx);
        setActiveName(c.activeName ?? list[idx]?.name ?? null);
        setKeySet(c.keySet);
        const r = list[idx];
        if (r) void fetchModels(r.provider, r.baseUrl, "", r.apiKeyEnvName);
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

  const setField = (patch: Partial<ProfileRow>) =>
    setProfiles((ps) => ps.map((p, i) => (i === editIndex ? { ...p, ...patch } : p)));

  const selectProfile = (index: number) => {
    setEditIndex(index);
    const r = profiles[index];
    if (r) void fetchModels(r.provider, r.baseUrl, apiKey, r.apiKeyEnvName);
  };

  const newProfile = () => {
    const row: ProfileRow = {
      name: `配置${profiles.length + 1}`,
      provider: "mock",
      model: "mock-default",
      baseUrl: "",
      apiKeyEnvName: "AGENT_API_KEY",
    };
    setProfiles((ps) => [...ps, row]);
    const idx = profiles.length;
    setEditIndex(idx);
    void fetchModels("mock", "", apiKey, "AGENT_API_KEY");
  };

  const deleteProfile = () => {
    if (profiles.length <= 1) return;
    const next = profiles.filter((_, i) => i !== editIndex);
    const idx = Math.max(0, editIndex - 1);
    setProfiles(next);
    setEditIndex(idx);
    const r = next[idx];
    if (r) void fetchModels(r.provider, r.baseUrl, apiKey, r.apiKeyEnvName);
  };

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
    if (profiles.length === 0) {
      setNotice({ kind: "err", text: "至少需要一个配置档" });
      return;
    }
    const seen = new Set<string>();
    for (const p of profiles) {
      const name = p.name.trim();
      if (!name) {
        setNotice({ kind: "err", text: "配置档名称不能为空" });
        return;
      }
      if (seen.has(name)) {
        setNotice({ kind: "err", text: `配置档名称重复：${name}` });
        return;
      }
      seen.add(name);
      if (!p.model.trim()) {
        setNotice({ kind: "err", text: `配置档「${name}」的模型名为空` });
        return;
      }
    }
    const active = (profiles[editIndex]?.name ?? "").trim();
    const payload: ProviderProfile[] = profiles.map((p) => ({
      name: p.name.trim(),
      provider: p.provider,
      model: p.model.trim(),
      baseUrl: p.baseUrl.trim() || undefined,
      apiKeyEnvName: p.apiKeyEnvName.trim() || undefined,
    }));
    setBusy(true);
    setNotice(null);
    try {
      const c = await saveProfiles({ profiles: payload, active, apiKey: apiKey || undefined });
      setActiveName(c.activeName ?? active);
      setKeySet(c.keySet);
      setApiKey("");
      const hint =
        c.provider === "mock" || c.provider === "ollama"
          ? `已保存 ${payload.length} 个配置档，当前「${active}」已生效（该 provider 不校验凭据）`
          : c.keySet
            ? `已保存 ${payload.length} 个配置档，当前「${active}」已生效`
            : `已保存 ${payload.length} 个配置档，当前「${active}」已生效，但 key 尚未配置`;
      setNotice({ kind: "ok", text: hint });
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
      if (!name) continue;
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>设置</DialogTitle>
          <DialogDescription>模型配置档可存多套并切换；保存后即时生效（有任务运行时会拒绝保存）。</DialogDescription>
        </DialogHeader>

        <div className="max-h-[55vh] space-y-5 overflow-y-auto pr-1">
          {/* 模型配置档 */}
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-xs text-muted-foreground">配置档</span>
              <select
                value={editIndex}
                onChange={(e) => selectProfile(Number(e.target.value))}
                className={cn(field, "min-w-0 flex-1 cursor-pointer")}
              >
                {profiles.map((p, i) => (
                  <option key={i} value={i}>
                    {(p.name || `配置${i + 1}`) + (p.name === activeName ? "（当前）" : "")}
                  </option>
                ))}
              </select>
              <Button variant="outline" size="sm" onClick={newProfile} disabled={busy}>
                <Plus />
                新建
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="size-7 shrink-0"
                onClick={deleteProfile}
                disabled={profiles.length <= 1 || busy}
                aria-label="删除配置档"
              >
                <Trash2 className="size-3.5" />
              </Button>
            </div>

            {cur && (
              <>
                <label className="block space-y-1">
                  <span className="text-xs text-muted-foreground">名称</span>
                  <Input value={cur.name} onChange={(e) => setField({ name: e.target.value })} placeholder="如 deepseek / ollama" />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs text-muted-foreground">Provider</span>
                  <select
                    value={cur.provider}
                    onChange={(e) => {
                      setField({ provider: e.target.value });
                      void fetchModels(e.target.value, cur.baseUrl, apiKey, cur.apiKeyEnvName);
                    }}
                    className={cn(field, "w-full cursor-pointer")}
                  >
                    {PROVIDERS.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                  <span className="block text-[11px] text-muted-foreground">
                    {PROVIDERS.find((p) => p.value === cur.provider)?.hint}
                  </span>
                </label>

                <label className="block space-y-1">
                  <span className="text-xs text-muted-foreground">模型名（可从列表选择，也可手动输入）</span>
                  <div className="flex gap-2">
                    <Input
                      list="model-options"
                      value={cur.model}
                      onChange={(e) => setField({ model: e.target.value })}
                      placeholder="如 deepseek-chat / claude-sonnet-5-5 / mock-default"
                      className="flex-1"
                    />
                    <datalist id="model-options">
                      {models.map((m) => (
                        <option key={m} value={m} />
                      ))}
                    </datalist>
                    <Button variant="outline" onClick={() => void fetchModels()} disabled={modelsLoading || busy}>
                      {modelsLoading ? "获取中…" : "获取模型"}
                    </Button>
                  </div>
                  {modelsError ? (
                    <span className="block text-[11px] text-amber-600">
                      无法获取模型列表：{modelsError}（可手动输入）
                    </span>
                  ) : models.length > 0 ? (
                    <span className="block text-[11px] text-muted-foreground">
                      共 {models.length} 个可选模型，点击输入框选择
                    </span>
                  ) : null}
                </label>

                <label className="block space-y-1">
                  <span className="text-xs text-muted-foreground">Base URL（OpenAI 兼容 / Ollama 可填）</span>
                  <Input value={cur.baseUrl} onChange={(e) => setField({ baseUrl: e.target.value })} placeholder="如 https://api.deepseek.com" />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs text-muted-foreground">API Key 环境变量名</span>
                  <Input
                    value={cur.apiKeyEnvName}
                    onChange={(e) => setField({ apiKeyEnvName: e.target.value })}
                    placeholder="AGENT_API_KEY"
                  />
                </label>

                <div className="space-y-1">
                  <span className="block text-xs text-muted-foreground">API Key（可选，仅注入当前档，不写盘）</span>
                  <div className="flex gap-2">
                    <Input
                      type="password"
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder={keySet ? "已配置（环境变量）" : "未配置"}
                      className="flex-1"
                    />
                    <Button variant="outline" onClick={doCheck} disabled={busy}>
                      检查凭据
                    </Button>
                  </div>
                </div>
              </>
            )}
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
          <Button onClick={doSave} disabled={busy || !cur}>
            {busy ? "处理中…" : "保存模型"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
