import type { ProviderConfig, ProviderProfile } from "@agent-platform/shared";
import type { AppConfig, StoredProfile } from "../config";
import { createChatModel } from "../providers/factory";
import { decryptSecret, encryptSecret } from "../security/crypto";

export interface ProfileInit {
  profiles: StoredProfile[];
  active?: string;
}

/**
 * 配置档内存状态：解密后的 key、当前激活档，以及保存配置档时的校验/加密。
 *
 * 这里不负责落盘与重建图——由 runtime 在调用 `apply` 后写 config.toml 并重建图。
 */
export class ProfileStore {
  profiles: StoredProfile[] = [];
  activeName?: string;
  private keys = new Map<string, string>();

  constructor(cfg: AppConfig, init?: ProfileInit) {
    if (init?.profiles?.length) {
      this.profiles = init.profiles;
      this.activeName = init.active ?? init.profiles[0]!.name;
    } else {
      this.profiles = [profileFromCfg(cfg)];
      this.activeName = this.profiles[0]!.name;
    }
    for (const p of this.profiles) {
      if (!p.encKey) continue;
      try {
        this.keys.set(p.name, decryptSecret(p.encKey));
      } catch {
        // 主密钥不匹配/损坏：该档视为未配置 key
      }
    }
  }

  keyFor(name: string | undefined): string | undefined {
    return name ? this.keys.get(name) : undefined;
  }

  activeKey(): string | undefined {
    return this.keyFor(this.activeName);
  }

  /**
   * 配置档的对外形态（key 值不回传）。
   *
   * @returns 每个配置档的名称/provider/model/baseUrl 与 hasKey。
   */
  publicProfiles(): ProviderProfile[] {
    return this.profiles.map((p) => ({
      name: p.name,
      provider: p.provider,
      model: p.model,
      baseUrl: p.baseUrl,
      hasKey: Boolean(this.keys.get(p.name)),
    }));
  }

  /**
   * 设置页展示用：当前 provider 配置（不含 key 值）+ 全部配置档。
   *
   * @param cfg 当前运行配置。
   * @returns 当前激活档信息与配置档列表。
   */
  info(cfg: AppConfig): ProviderConfig {
    return {
      provider: cfg.provider,
      model: cfg.model,
      baseUrl: cfg.baseUrl,
      keySet: Boolean(cfg.apiKey),
      activeName: this.activeName,
      profiles: this.publicProfiles(),
    };
  }

  /**
   * 应用一整套配置档并切到 `active`：合并/加密 key、校验 provider。
   *
   * @param input 配置档列表、激活档名与可选明文 key。
   * @param cfg 当前运行配置（保留 host/port/dbPath 等非 provider 字段）。
   * @returns 切换后的运行配置。
   * @throws 配置档为空、激活档不存在或 provider 非法时抛错，且不修改当前状态。
   */
  apply(
    input: { profiles: ProviderProfile[]; active: string; keys?: Record<string, string> },
    cfg: AppConfig,
  ): AppConfig {
    if (input.profiles.length === 0) throw new Error("至少需要一个配置档");
    const active = input.profiles.find((p) => p.name === input.active);
    if (!active) throw new Error(`配置档不存在: ${input.active}`);

    // 合并 key：本次传入的 keys 覆盖；未传的沿用内存里已有的 key。
    const nextKeys = new Map<string, string>();
    const stored: StoredProfile[] = input.profiles.map((p) => {
      const incoming = input.keys?.[p.name];
      const key = incoming !== undefined && incoming !== "" ? incoming : this.keys.get(p.name);
      if (key) nextKeys.set(p.name, key);
      return {
        name: p.name,
        provider: p.provider,
        model: p.model,
        baseUrl: p.baseUrl,
        encKey: key ? encryptSecret(key) : undefined,
      };
    });

    const nextCfg: AppConfig = {
      ...cfg,
      provider: active.provider,
      model: active.model,
      baseUrl: active.baseUrl,
      apiKey: nextKeys.get(active.name),
    };
    createChatModel(nextCfg); // 非法 provider 在此抛错，不会改动状态

    this.keys = nextKeys;
    this.profiles = stored;
    this.activeName = active.name;
    return nextCfg;
  }
}

/**
 * 用当前 cfg 兜一个名为 `default` 的配置档（无持久化配置档时）。
 *
 * @param cfg 当前运行配置。
 * @returns 仅有 provider/model/baseUrl 的单个配置档。
 */
export function profileFromCfg(cfg: AppConfig): StoredProfile {
  return {
    name: "default",
    provider: cfg.provider,
    model: cfg.model,
    baseUrl: cfg.baseUrl,
  };
}
