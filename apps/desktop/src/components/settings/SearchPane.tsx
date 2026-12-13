import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { field } from "./types";

/**
 * 搜索面板：搜索源选择 + Tavily key（加密保存）。
 */
export function SearchPane(props: {
  provider: "bing" | "tavily";
  keySet: boolean;
  apiKey: string;
  busy: boolean;
  onProviderChange: (provider: "bing" | "tavily") => void;
  onApiKeyChange: (value: string) => void;
  onSave: () => void;
}) {
  const { provider, keySet, apiKey, busy, onProviderChange, onApiKeyChange, onSave } = props;
  return (
    <div className="space-y-3">
      <label className="block space-y-1">
        <span className="text-xs text-muted-foreground">搜索源</span>
        <select
          value={provider}
          onChange={(e) => onProviderChange(e.target.value as "bing" | "tavily")}
          className={`${field} w-full cursor-pointer`}
          disabled={busy}
        >
          <option value="bing">Bing RSS（无需 API key）</option>
          <option value="tavily">Tavily（需要 API key）</option>
        </select>
        <span className="block text-[11px] text-muted-foreground">
          默认 Bing RSS；Tavily 更适合 agent 场景，但需要 key。
        </span>
      </label>

      {provider === "tavily" && (
        <label className="block space-y-1" htmlFor="search-tavily-key">
          <span className="text-xs text-muted-foreground">Tavily API Key</span>
          <Input
            id="search-tavily-key"
            type="password"
            value={apiKey}
            onChange={(e) => onApiKeyChange(e.target.value)}
            disabled={busy}
            placeholder={keySet ? "已保存（留空则不修改）" : "tvly-..."}
            autoComplete="off"
          />
          <span className="block text-[11px] text-muted-foreground">
            AES-GCM 加密保存到 config.toml，不会回传界面。
          </span>
        </label>
      )}

      <div className="flex items-center gap-2">
        <Button size="sm" onClick={onSave} disabled={busy}>
          {busy ? "保存中…" : "保存搜索设置"}
        </Button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        环境变量 AGENT_SEARCH_PROVIDER / TAVILY_API_KEY 会覆盖这里的设置。
      </p>
    </div>
  );
}
