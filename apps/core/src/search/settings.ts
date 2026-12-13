/** 当前生效的搜索设置（由 ConfigService 在启动/保存时注入）。 */
export interface SearchSettings {
  /** 搜索源；未配置时由 `web_search` 自动选择。 */
  provider?: string;
  /** 解密后的 Tavily key。 */
  apiKey?: string;
}

let current: SearchSettings = {};

/**
 * 更新进程内生效的搜索设置，让 `web_search` 无需重建图即可使用新配置。
 *
 * @param next 搜索源与明文 key（可为空）。
 */
export function setSearchSettings(next: SearchSettings): void {
  current = { ...next };
}

/**
 * 读取进程内生效的搜索设置。
 *
 * @returns 当前搜索设置快照。
 */
export function getSearchSettings(): SearchSettings {
  return current;
}
