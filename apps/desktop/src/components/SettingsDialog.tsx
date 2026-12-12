import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Plus, Pencil, Trash2, Cpu, Plug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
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

/** provider 配置档的编辑形态（字段全字符串便于 Input 绑定）。 */
interface ProfileRow {
  name: string;
  provider: string;
  model: string;
  baseUrl: string;
  apiKeyEnvName: string;
}

/** MCP 服务的编辑/展示形态。 */
interface McpRow {
  key: string;
  name: string;
  command: string;
  args: string;
  enabled: boolean;
  status?: "connected" | "error" | "disabled";
  tools: number;
  error?: string;
}

interface McpDraft {
  name: string;
  command: string;
  args: string;
  enabled: boolean;
}

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  getConfig: () => Promise<ProviderConfig>;
  saveProfiles: (input: {
    profiles: ProviderProfile[];
    active: string;
    apiKey?: string;
    keys?: Record<string, string>;
  }) => Promise<ProviderConfig>;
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

type Tab = "model" | "mcp";

const field =
  "h-8 rounded-md border border-input bg-background px-2.5 text-sm outline-none focus:border-ring focus:ring-2 focus:ring-ring/50";

const toProfiles = (rows: ProfileRow[]): ProviderProfile[] =>
  rows.map((p) => ({
    name: p.name.trim(),
    provider: p.provider,
    model: p.model.trim(),
    baseUrl: p.baseUrl.trim() || undefined,
    apiKeyEnvName: p.apiKeyEnvName.trim() || undefined,
  }));

const mcpRowFromInfo = (s: McpServerInfo): McpRow => ({
  key: s.name,
  name: s.name,
  command: s.config?.command ?? "",
  args: (s.config?.args ?? []).join(" "),
  enabled: s.config?.enabled !== false,
  status: s.status,
  tools: s.tools,
  error: s.error,
});

/** 设置页：左侧大类（模型 / MCP 服务），右侧对应内容。 */
export function SettingsDialog(props: SettingsDialogProps) {
  const { open, onOpenChange, getConfig, saveProfiles, checkConfig, listModels, getMcp, saveMcp } = props;
  const [tab, setTab] = useState<Tab>("model");
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [activeName, setActiveName] = useState<string | null>(null);
  const [keySet, setKeySet] = useState(false);
  const [mcpRows, setMcpRows] = useState<McpRow[]>([]);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // 二级编辑弹窗
  const [profileEdit, setProfileEdit] = useState<{ index: number; draft: ProfileRow; apiKey: string } | null>(null);
  const [mcpEdit, setMcpEdit] = useState<{ key: string; isNew: boolean; draft: McpDraft } | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);

  const fetchModels = async (p: string, b: string, key: string, envName: string) => {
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

  // 打开时载入配置档与 MCP 服务
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setNotice(null);
    setTab("model");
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
        setProfiles(list);
        setActiveName(c.activeName ?? list[0]?.name ?? null);
        setKeySet(c.keySet);
      })
      .catch((e) => alive && setNotice({ kind: "err", text: (e as Error).message }));
    getMcp()
      .then((list) => alive && setMcpRows(list.map(mcpRowFromInfo)))
      .catch((e) => alive && setNotice({ kind: "err", text: (e as Error).message }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  /* ---------------- 模型配置档 ---------------- */

  const persistProfiles = async (nextRows: ProfileRow[], active: string, keys?: Record<string, string>) => {
    const c = await saveProfiles({ profiles: toProfiles(nextRows), active, keys });
    setProfiles(nextRows);
    setActiveName(c.activeName ?? active);
    setKeySet(c.keySet);
    setNotice({ kind: "ok", text: `已保存，当前生效：${c.activeName ?? active}` });
  };

  const activate = async (name: string) => {
    if (name === activeName) return;
    setBusy(true);
    setNotice(null);
    try {
      await persistProfiles(profiles, name);
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const openProfileEdit = (index: number) => {
    const draft: ProfileRow =
      index >= 0
        ? { ...profiles[index] }
        : { name: `配置${profiles.length + 1}`, provider: "mock", model: "mock-default", baseUrl: "", apiKeyEnvName: "AGENT_API_KEY" };
    setProfileEdit({ index, draft, apiKey: "" });
    void fetchModels(draft.provider, draft.baseUrl, "", draft.apiKeyEnvName);
  };

  const patchDraft = (patch: Partial<ProfileRow>) =>
    setProfileEdit((pe) => (pe ? { ...pe, draft: { ...pe.draft, ...patch } } : pe));

  const saveProfileEdit = async () => {
    if (!profileEdit) return;
    const { index, draft, apiKey } = profileEdit;
    const name = draft.name.trim();
    if (!name) return setNotice({ kind: "err", text: "配置档名称不能为空" });
    if (!draft.model.trim()) return setNotice({ kind: "err", text: "模型名不能为空" });
    if (profiles.some((p, i) => i !== index && p.name.trim() === name)) {
      return setNotice({ kind: "err", text: `配置档名称重复：${name}` });
    }
    const nextRows = index >= 0 ? profiles.map((p, i) => (i === index ? { ...draft, name } : p)) : [...profiles, { ...draft, name }];
    const active = activeName && nextRows.some((p) => p.name === activeName) ? activeName : nextRows[0]!.name;
    setBusy(true);
    setNotice(null);
    try {
      const keys = apiKey ? { [name]: apiKey } : undefined;
      await persistProfiles(nextRows, active, keys);
      setProfileEdit(null);
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const deleteProfileEdit = async () => {
    if (!profileEdit || profiles.length <= 1) return;
    const nextRows = profiles.filter((_, i) => i !== profileEdit.index);
    const active = activeName && nextRows.some((p) => p.name === activeName) ? activeName : nextRows[0]!.name;
    setBusy(true);
    setNotice(null);
    try {
      await persistProfiles(nextRows, active);
      setProfileEdit(null);
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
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

  /* ---------------- MCP 服务 ---------------- */

  const persistMcp = async (nextRows: McpRow[]) => {
    const servers: Record<string, McpServerConfig> = {};
    for (const r of nextRows) {
      const name = r.name.trim();
      if (!name) continue;
      const args = r.args.trim();
      servers[name] = {
        type: "stdio",
        command: r.command.trim(),
        args: args ? args.split(/\s+/).filter(Boolean) : undefined,
        enabled: r.enabled,
      };
    }
    const list = await saveMcp(servers);
    setMcpRows(list.map(mcpRowFromInfo));
    const errors = list.filter((s) => s.status === "error");
    setNotice({
      kind: errors.length ? "err" : "ok",
      text: errors.length
        ? `已保存；失败: ${errors.map((e) => `${e.name}(${e.error})`).join("、")}`
        : `已保存：${list.map((s) => `${s.name}(${s.status === "disabled" ? "停用" : `${s.tools} 工具`})`).join("、")}`,
    });
  };

  const toggleMcp = async (key: string) => {
    const nextRows = mcpRows.map((r) => (r.key === key ? { ...r, enabled: !r.enabled } : r));
    setBusy(true);
    setNotice(null);
    try {
      await persistMcp(nextRows);
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const openMcpEdit = (key: string) => {
    const row = mcpRows.find((r) => r.key === key);
    const draft: McpDraft = row
      ? { name: row.name, command: row.command, args: row.args, enabled: row.enabled }
      : { name: "", command: "", args: "", enabled: true };
    setMcpEdit({ key: row ? key : `new-${Date.now()}`, isNew: !row, draft });
  };

  const patchMcpDraft = (patch: Partial<McpDraft>) =>
    setMcpEdit((me) => (me ? { ...me, draft: { ...me.draft, ...patch } } : me));

  const saveMcpEdit = async () => {
    if (!mcpEdit) return;
    const name = mcpEdit.draft.name.trim();
    if (!name) return setNotice({ kind: "err", text: "服务名不能为空" });
    if (!mcpEdit.draft.command.trim()) return setNotice({ kind: "err", text: "命令不能为空" });
    if (mcpRows.some((r) => r.key !== mcpEdit.key && r.name.trim() === name)) {
      return setNotice({ kind: "err", text: `服务名重复：${name}` });
    }
    const newRow: McpRow = {
      key: mcpEdit.key,
      name,
      command: mcpEdit.draft.command,
      args: mcpEdit.draft.args,
      enabled: mcpEdit.draft.enabled,
      tools: 0,
    };
    const nextRows = mcpEdit.isNew ? [...mcpRows, newRow] : mcpRows.map((r) => (r.key === mcpEdit.key ? { ...r, ...newRow } : r));
    setBusy(true);
    setNotice(null);
    try {
      await persistMcp(nextRows);
      setMcpEdit(null);
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const deleteMcpEdit = async () => {
    if (!mcpEdit || mcpEdit.isNew) return;
    const nextRows = mcpRows.filter((r) => r.key !== mcpEdit.key);
    setBusy(true);
    setNotice(null);
    try {
      await persistMcp(nextRows);
      setMcpEdit(null);
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  /* ---------------- 渲染 ---------------- */

  const statusBadge = (r: McpRow) => {
    if (!r.enabled) return <Badge variant="outline">已停用</Badge>;
    if (r.status === "connected") return <Badge variant="secondary">已连接 · {r.tools} 工具</Badge>;
    if (r.status === "error") return <Badge variant="destructive">连接失败</Badge>;
    return <Badge variant="outline">未知</Badge>;
  };

  const navItem = (t: Tab, label: string, icon: ReactNode) => (
    <button
      onClick={() => setTab(t)}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm",
        tab === t ? "bg-accent font-medium" : "text-muted-foreground hover:bg-accent/50",
      )}
    >
      {icon}
      {label}
    </button>
  );

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>设置</DialogTitle>
            <DialogDescription>左侧选择类别，右侧配置。改动保存后即时生效。</DialogDescription>
          </DialogHeader>

          <div className="flex min-h-[340px] gap-3">
            <nav className="w-28 shrink-0 space-y-1 border-r pr-2">
              {navItem("model", "模型", <Cpu className="size-3.5" />)}
              {navItem("mcp", "MCP 服务", <Plug className="size-3.5" />)}
            </nav>

            <div className="min-w-0 flex-1 space-y-3 overflow-y-auto pr-1" style={{ maxHeight: "55vh" }}>
              {tab === "model" && (
                <div className="space-y-2">
                  {profiles.map((p, i) => {
                    const isActive = p.name === activeName;
                    return (
                      <div
                        key={i}
                        className={cn(
                          "flex items-center gap-2 rounded-md border p-2.5",
                          isActive && "border-primary/50 bg-accent/40",
                        )}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-medium">{p.name}</span>
                            {isActive && <Badge>当前生效</Badge>}
                          </div>
                          <div className="truncate text-[11px] text-muted-foreground">
                            {p.provider} · {p.model}
                            {p.baseUrl ? ` · ${p.baseUrl}` : ""}
                          </div>
                        </div>
                        {!isActive && (
                          <Button size="sm" variant="outline" onClick={() => void activate(p.name)} disabled={busy}>
                            设为生效
                          </Button>
                        )}
                        <Button size="sm" variant="secondary" onClick={() => openProfileEdit(i)} disabled={busy}>
                          <Pencil />
                          设置
                        </Button>
                      </div>
                    );
                  })}
                  <Button variant="outline" size="sm" onClick={() => openProfileEdit(-1)} disabled={busy}>
                    <Plus />
                    新建配置
                  </Button>
                </div>
              )}

              {tab === "mcp" && (
                <div className="space-y-2">
                  {mcpRows.length === 0 && (
                    <p className="text-[11px] text-muted-foreground">尚未配置 MCP 服务，点「添加服务」。</p>
                  )}
                  {mcpRows.map((r) => (
                    <div key={r.key} className={cn("space-y-1.5 rounded-md border p-2.5", !r.enabled && "opacity-70")}>
                      <div className="flex items-center gap-2">
                        <span className="truncate font-mono text-sm font-medium">{r.name}</span>
                        {statusBadge(r)}
                        <div className="ml-auto flex shrink-0 items-center gap-1">
                          <Button size="sm" variant="outline" onClick={() => void toggleMcp(r.key)} disabled={busy}>
                            {r.enabled ? "停用" : "启用"}
                          </Button>
                          <Button size="sm" variant="secondary" onClick={() => openMcpEdit(r.key)} disabled={busy}>
                            <Pencil />
                            编辑
                          </Button>
                        </div>
                      </div>
                      <div className="truncate text-[11px] text-muted-foreground">
                        {r.command} {r.args}
                      </div>
                      {r.enabled && r.status === "error" && (
                        <p className="text-[11px] text-red-600">{r.error}</p>
                      )}
                    </div>
                  ))}
                  <Button variant="outline" size="sm" onClick={() => openMcpEdit("")} disabled={busy}>
                    <Plus />
                    添加服务
                  </Button>
                </div>
              )}

              {notice && (
                <p className={cn("text-xs", notice.kind === "ok" ? "text-emerald-600" : "text-red-600")}>
                  {notice.text}
                </p>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 二级：模型配置档编辑 */}
      <Dialog open={!!profileEdit} onOpenChange={(o) => !o && setProfileEdit(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{profileEdit && profileEdit.index >= 0 ? "编辑模型配置" : "新建模型配置"}</DialogTitle>
            <DialogDescription>一个命名配置档，保存后可随时在上方列表切换生效。</DialogDescription>
          </DialogHeader>
          {profileEdit && (
            <div className="space-y-3">
              <label className="block space-y-1">
                <span className="text-xs text-muted-foreground">名称</span>
                <Input value={profileEdit.draft.name} onChange={(e) => patchDraft({ name: e.target.value })} placeholder="如 deepseek / ollama" />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-muted-foreground">Provider</span>
                <select
                  value={profileEdit.draft.provider}
                  onChange={(e) => {
                    patchDraft({ provider: e.target.value });
                    void fetchModels(e.target.value, profileEdit.draft.baseUrl, profileEdit.apiKey, profileEdit.draft.apiKeyEnvName);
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
                  {PROVIDERS.find((p) => p.value === profileEdit.draft.provider)?.hint}
                </span>
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-muted-foreground">模型名（可选列表或手输）</span>
                <div className="flex gap-2">
                  <Input
                    list="model-options"
                    value={profileEdit.draft.model}
                    onChange={(e) => patchDraft({ model: e.target.value })}
                    className="flex-1"
                    placeholder="如 deepseek-chat / mock-default"
                  />
                  <datalist id="model-options">
                    {models.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                  <Button
                    variant="outline"
                    onClick={() => void fetchModels(profileEdit.draft.provider, profileEdit.draft.baseUrl, profileEdit.apiKey, profileEdit.draft.apiKeyEnvName)}
                    disabled={modelsLoading || busy}
                  >
                    {modelsLoading ? "获取中…" : "获取模型"}
                  </Button>
                </div>
                {modelsError ? (
                  <span className="block text-[11px] text-amber-600">无法获取模型列表：{modelsError}（可手动输入）</span>
                ) : models.length > 0 ? (
                  <span className="block text-[11px] text-muted-foreground">共 {models.length} 个可选模型</span>
                ) : null}
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-muted-foreground">Base URL（OpenAI 兼容 / Ollama 可填）</span>
                <Input value={profileEdit.draft.baseUrl} onChange={(e) => patchDraft({ baseUrl: e.target.value })} placeholder="如 https://api.deepseek.com" />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-muted-foreground">API Key 环境变量名</span>
                <Input value={profileEdit.draft.apiKeyEnvName} onChange={(e) => patchDraft({ apiKeyEnvName: e.target.value })} placeholder="AGENT_API_KEY" />
              </label>
              <div className="space-y-1">
                <span className="block text-xs text-muted-foreground">API Key（可选，仅注入本档，不写盘）</span>
                <div className="flex gap-2">
                  <Input
                    type="password"
                    value={profileEdit.apiKey}
                    onChange={(e) => setProfileEdit({ ...profileEdit, apiKey: e.target.value })}
                    placeholder={keySet && profileEdit.draft.name === activeName ? "已配置（环境变量）" : "未配置"}
                    className="flex-1"
                  />
                  <Button variant="outline" onClick={doCheck} disabled={busy}>
                    检查凭据
                  </Button>
                </div>
              </div>
            </div>
          )}
          <DialogFooter className="flex items-center gap-2">
            {profileEdit && profileEdit.index >= 0 && profiles.length > 1 && (
              <Button variant="destructive" onClick={deleteProfileEdit} disabled={busy} className="mr-auto">
                <Trash2 />
                删除
              </Button>
            )}
            <Button variant="outline" onClick={() => setProfileEdit(null)} disabled={busy}>
              取消
            </Button>
            <Button onClick={saveProfileEdit} disabled={busy}>
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 二级：MCP 服务编辑 */}
      <Dialog open={!!mcpEdit} onOpenChange={(o) => !o && setMcpEdit(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{mcpEdit && !mcpEdit.isNew ? "编辑 MCP 服务" : "添加 MCP 服务"}</DialogTitle>
            <DialogDescription>stdio 服务；停用后不再连接、不注册工具。</DialogDescription>
          </DialogHeader>
          {mcpEdit && (
            <div className="space-y-3">
              <label className="block space-y-1">
                <span className="text-xs text-muted-foreground">名称</span>
                <Input value={mcpEdit.draft.name} onChange={(e) => patchMcpDraft({ name: e.target.value })} placeholder="如 echo" />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-muted-foreground">命令</span>
                <Input value={mcpEdit.draft.command} onChange={(e) => patchMcpDraft({ command: e.target.value })} placeholder="如 bun" />
              </label>
              <label className="block space-y-1">
                <span className="text-xs text-muted-foreground">参数（空格分隔）</span>
                <Input value={mcpEdit.draft.args} onChange={(e) => patchMcpDraft({ args: e.target.value })} placeholder="run --cwd apps/core script/mcp-echo.mjs" />
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={mcpEdit.draft.enabled}
                  onChange={(e) => patchMcpDraft({ enabled: e.target.checked })}
                />
                启用该服务
              </label>
            </div>
          )}
          <DialogFooter className="flex items-center gap-2">
            {mcpEdit && !mcpEdit.isNew && (
              <Button variant="destructive" onClick={deleteMcpEdit} disabled={busy} className="mr-auto">
                <Trash2 />
                删除
              </Button>
            )}
            <Button variant="outline" onClick={() => setMcpEdit(null)} disabled={busy}>
              取消
            </Button>
            <Button onClick={saveMcpEdit} disabled={busy}>
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
