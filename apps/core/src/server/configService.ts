import type {
  ModelListResult,
  ProviderConfig,
  ProviderProfile,
  SearchConfig,
} from "@agent-platform/shared";
import {
  writeConfigFile,
  DEFAULT_CONFIG_PATH,
  type AppConfig,
  type PersistedMcp,
  type PersistedSearch,
} from "../config";
import { hasProviderCredentials } from "../providers/factory";
import { listAvailableModels } from "../providers/models";
import { setSearchSettings } from "../search/settings";
import { decryptSecret, encryptSecret } from "../security/crypto";
import { ModelContextCache } from "./modelContextCache";
import { ProfileStore, type ProfileInit } from "./profileStore";

export interface ConfigServiceOptions {
  /** 配置文件路径；设置页保存写回这里。 */
  configPath?: string;
  /** 当前 MCP 配置（写回 config.toml 时保持不丢）。 */
  getMcp: () => PersistedMcp;
  /** 启动时读取的 `[search]` 段（含密文）。 */
  initSearch?: PersistedSearch;
  /** 配置变更后的回调（runtime 重建图）。 */
  onChanged: () => void;
}

/**
 * 运行配置门面：配置档 / Key / 激活档 / 模型列表 / 上下文窗口缓存。
 * 保存时统一写回启动配置文件；配置变化后通过 `onChanged` 让 runtime 重建图。
 */
export class ConfigService {
  /** 当前运行配置（激活档 provider/model/baseUrl + 解密后的 key）。 */
  current: AppConfig;
  private readonly profiles: ProfileStore;
  private readonly modelContexts = new ModelContextCache();
  private readonly configPath: string;
  private readonly persistedSearch: PersistedSearch;
  /** 启动时是否已存在用户配置档（没有则可能需要首次引导）。 */
  private hasStoredProfiles: boolean;
  private searchKey?: string;

  constructor(cfg: AppConfig, init: ProfileInit | undefined, private readonly opts: ConfigServiceOptions) {
    this.configPath = opts.configPath ?? DEFAULT_CONFIG_PATH;
    this.profiles = new ProfileStore(cfg, init);
    this.hasStoredProfiles = Boolean(init?.profiles?.length);
    this.current = { ...cfg, apiKey: this.profiles.activeKey() };
    this.persistedSearch = { ...(opts.initSearch ?? {}) };
    if (this.persistedSearch.provider && this.persistedSearch.provider !== "tavily") {
      this.persistedSearch.provider = "bing";
    }
    this.searchKey = decryptKey(this.persistedSearch.api_key_enc);
    setSearchSettings({ provider: this.searchProvider(), apiKey: this.searchKey });
  }

  /**
   * 当前搜索源（非法值回退 bing）。
   *
   * @returns `bing` 或 `tavily`。
   */
  private searchProvider(): "bing" | "tavily" {
    return this.persistedSearch.provider === "tavily" ? "tavily" : "bing";
  }

  /**
   * 设置页展示用：搜索配置（不含 key 值）。
   *
   * @returns 搜索源与是否已保存 Tavily key。
   */
  searchInfo(): SearchConfig {
    return { provider: this.searchProvider(), keySet: Boolean(this.searchKey) };
  }

  /**
   * 保存搜索配置：可更新 Tavily key（加密落盘），并让 `web_search` 立即生效。
   *
   * @param input provider 与可选明文 key；key 留空表示保留已保存的 key。
   * @param configPath 可覆盖配置文件路径（测试用）。
   * @returns 保存后的搜索配置（不含 key）。
   * @throws provider 非法或 Tavily 缺 key 时抛错。
   */
  saveSearch(input: { provider: string; apiKey?: string }, configPath?: string): SearchConfig {
    if (input.provider !== "bing" && input.provider !== "tavily") {
      throw new Error(`搜索 provider 非法: ${input.provider}`);
    }
    const apiKey = input.apiKey?.trim();
    if (apiKey) {
      this.searchKey = apiKey;
      this.persistedSearch.api_key_enc = encryptSecret(apiKey);
    }
    if (input.provider === "tavily" && !this.searchKey) {
      throw new Error("Tavily 需要 API key");
    }
    this.persistedSearch.provider = input.provider;
    setSearchSettings({ provider: input.provider, apiKey: this.searchKey });
    this.persist(configPath);
    return this.searchInfo();
  }

  /**
   * 设置页展示用：当前 provider 配置（不含 key 值）+ 全部配置档。
   *
   * @returns 当前激活档信息与配置档列表。
   */
  info(): ProviderConfig {
    return {
      ...this.profiles.info(this.current),
      needsSetup: this.needsSetup(),
    };
  }

  /**
   * 是否需要首次引导：没有用户保存的配置档，且当前 provider 是 mock 或缺凭据。
   * 环境变量直接提供 ollama 等可用 provider 时不打扰用户。
   */
  private needsSetup(): boolean {
    return (
      !this.hasStoredProfiles &&
      (this.current.provider === "mock" || !hasProviderCredentials(this.current))
    );
  }

  /**
   * 检查当前 provider 凭据是否就绪（mock/ollama 恒可用）。
   *
   * @returns `ok` 与供界面展示的提示文案。
   */
  check(): { ok: boolean; message: string } {
    if (hasProviderCredentials(this.current)) return { ok: true, message: "凭据已就绪" };
    return { ok: false, message: "缺少 API Key（请在该配置档填入）" };
  }

  /**
   * 从 provider 的 Base URL 拉取模型列表，并缓存其返回的上下文窗口。
   *
   * @param params provider/baseUrl 与凭据来源（显式 key 优先于配置档已存 key）。
   * @returns 模型名列表与上下文窗口；失败时带 `error`。
   */
  async listModels(params: {
    provider: string;
    baseUrl?: string;
    profileName?: string;
    apiKey?: string;
  }): Promise<ModelListResult> {
    const apiKey = params.apiKey ?? this.profiles.keyFor(params.profileName);
    const result = await listAvailableModels({
      provider: params.provider,
      baseUrl: params.baseUrl,
      apiKey,
    });
    this.modelContexts.remember(params.provider, params.baseUrl, result.contextWindows);
    return result;
  }

  /**
   * 当前模型在模型列表里返回的上下文窗口。
   *
   * @returns token 数；没有缓存时返回 `undefined`，由调用方回退估算。
   */
  contextWindow(): number | undefined {
    return this.modelContexts.get(
      this.current.provider,
      this.current.baseUrl,
      this.current.model,
    );
  }

  /**
   * 保存整套配置档并切换激活档（校验、加密、重建图、落盘）。
   *
   * @param input 配置档列表、激活档名与可选明文 key。
   * @param configPath 可覆盖配置文件路径（测试用）。
   * @returns 保存后的配置信息。
   * @throws 配置档为空、激活档不存在或 provider 非法时抛错。
   */
  apply(
    input: { profiles: ProviderProfile[]; active: string; keys?: Record<string, string> },
    configPath?: string,
  ): ProviderConfig {
    const cfg = this.profiles.apply(input, this.current);
    this.current = cfg;
    this.hasStoredProfiles = true;
    this.opts.onChanged();
    this.persist(configPath);
    return this.info();
  }

  /**
   * 切换到某个已保存的配置档。
   *
   * @param name 配置档名。
   * @param configPath 可覆盖配置文件路径（测试用）。
   * @returns 切换后的配置信息。
   * @throws 配置档不存在时抛错。
   */
  activate(name: string, configPath?: string): ProviderConfig {
    if (!this.profiles.profiles.some((p) => p.name === name)) {
      throw new Error(`配置档不存在: ${name}`);
    }
    return this.apply({ profiles: this.profiles.publicProfiles(), active: name }, configPath);
  }

  /**
   * 把当前配置 + 配置档 + MCP + 搜索配置写回配置文件。
   *
   * @param configPath 可覆盖配置文件路径（默认用启动时的路径）。
   */
  persist(configPath?: string): void {
    writeConfigFile(
      this.current,
      configPath ?? this.configPath,
      this.opts.getMcp(),
      this.profiles.profiles,
      this.profiles.activeName,
      this.persistedSearch,
    );
  }
}

function decryptKey(blob?: string): string | undefined {
  if (!blob) return undefined;
  try {
    return decryptSecret(blob);
  } catch {
    return undefined;
  }
}
