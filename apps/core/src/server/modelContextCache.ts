// provider 在 `/models` 返回的上下文窗口缓存。
// 键为 provider|baseUrl|model；context.get 优先使用这里的真实值。
export class ModelContextCache {
  private readonly windows = new Map<string, number>();

  /**
   * 记录一次模型列表拉取返回的窗口。
   *
   * @param provider provider 名（如 openai-compatible）。
   * @param baseUrl 端点地址（用于区分同名模型）。
   * @param windows 模型 id → 窗口大小；没有的模型不写入。
   */
  remember(provider: string, baseUrl: string | undefined, windows?: Record<string, number>): void {
    for (const [model, size] of Object.entries(windows ?? {})) {
      this.windows.set(this.key(provider, baseUrl, model), size);
    }
  }

  /**
   * 查询某个模型的缓存窗口。
   *
   * @returns token 数；未缓存返回 `undefined`。
   */
  get(provider: string, baseUrl: string | undefined, model: string): number | undefined {
    return this.windows.get(this.key(provider, baseUrl, model));
  }

  // 缓存键：provider + baseUrl + model（去掉 baseUrl 末尾斜杠）。
  private key(provider: string, baseUrl: string | undefined, model: string): string {
    return `${provider}|${(baseUrl ?? "").replace(/\/+$/, "")}|${model}`;
  }
}
