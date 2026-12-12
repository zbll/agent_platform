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
  /** 是否已保存 key（界面提示用，不回传 key 值）。 */
  hasKey?: boolean;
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
    keys?: Record<string, string>;
  }) => Promise<ProviderConfig>;
  checkConfig: () => Promise<{ ok: boolean; message: string }>;
  listModels: (params: {
    provider: string;
    baseUrl?: string;
    profileName?: string;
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
  }));

/** ProviderConfig.profiles → 编辑行（带 hasKey 供界面提示）。 */
const rowsFromConfig = (c: ProviderConfig): ProfileRow[] =>
  (c.profiles ?? []).map((p) => ({
    name: p.name,
    provider: p.provider,
    model: p.model,
    baseUrl: p.baseUrl ?? "",
    hasKey: Boolean(p.hasKey),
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
  const { open, onOpenChange, getConfig, saveProfiles, listModels, getMcp, saveMcp } = props;
  const [tab, setTab] = useState<Tab>("model");
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [activeName, setActiveName] = useState<string | null>(null);
  const [mcpRows, setMcpRows] = useState<McpRow[]>([]);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkMsg, setCheckMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // 二级编辑弹窗
  const [profileEdit, setProfileEdit] = useState<{ index: number; draft: ProfileRow; apiKey: string } | null>(null);
  const [mcpEdit, setMcpEdit] = useState<{ key: string; isNew: boolean; draft: McpDraft } | null>(null);

  // 打开时载入配置档与 MCP 服务
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setNotice(null);
    setTab("model");
    getConfig()
      .then((c) => {
        if (!alive) return;
        const list: ProfileRow[] =
          c.profiles && c.profiles.length > 0
            ? rowsFromConfig(c)
            : [
                {
                  name: c.activeName ?? "default",
                  provider: c.provider,
                  model: c.model,
                  baseUrl: c.baseUrl ?? "",
                  hasKey: c.keySet,
                },
              ];
        setProfiles(list);
        setActiveName(c.activeName ?? list[0]?.name ?? null);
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
    setProfiles(rowsFromConfig(c));
    setActiveName(c.activeName ?? active);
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
        : { name: `配置${profiles.length + 1}`, provider: "mock", model: "", baseUrl: "", hasKey: false };
    setCheckMsg(null);
    setProfileEdit({ index, draft, apiKey: "" });
  };

  const patchDraft = (patch: Partial<ProfileRow>) =>
    setProfileEdit((pe) => (pe ? { ...pe, draft: { ...pe.draft, ...patch } } : pe));

  const saveProfileEdit = async () => {
    if (!profileEdit) return;
    const { index, draft, apiKey } = profileEdit;
    const name = draft.name.trim();
    if (!name) return setNotice({ kind: "err", text: "配置档名称不能为空" });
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

  /** 检查当前编辑配置档的凭据：用该档已保存的 key 尝试拉模型列表。 */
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
        "flex w-full items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-left text-sm",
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
            <nav className="w-32 shrink-0 space-y-1 border-r pr-2">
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
                        <Button
                          size="icon-sm"
                          variant="secondary"
                          onClick={() => openProfileEdit(i)}
                          disabled={busy}
                          aria-label="设置"
                          title="设置"
                        >
                          <Pencil />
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
                          <Button
                            size="icon-sm"
                            variant="secondary"
                            onClick={() => openMcpEdit(r.key)}
                            disabled={busy}
                            aria-label="编辑"
                            title="编辑"
                          >
                            <Pencil />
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
                  onChange={(e) => patchDraft({ provider: e.target.value })}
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
              <label className="block space-y-1">
                <span className="text-xs text-muted-foreground">Base URL（OpenAI 兼容 / Ollama 可填）</span>
                <Input value={profileEdit.draft.baseUrl} onChange={(e) => patchDraft({ baseUrl: e.target.value })} placeholder="如 https://api.deepseek.com" />
              </label>
              <div className="space-y-1">
                <span className="block text-xs text-muted-foreground">API Key（加密保存；留空则不修改）</span>
                <div className="flex gap-2">
                  <Input
                    type="password"
                    value={profileEdit.apiKey}
                    onChange={(e) => setProfileEdit({ ...profileEdit, apiKey: e.target.value })}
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
