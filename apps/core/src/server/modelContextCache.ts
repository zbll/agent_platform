/**
 * provider 在 `/models` 返回的上下文窗口缓存。
 * 键为 provider|baseUrl|model；context.get 优先使用这里的真实值。
 */
export class ModelContextCache {
  private readonly windows = new Map<string, number>();

  /** 记录一次模型列表拉取返回的窗口（没有的模型不写入）。 */
  remember(provider: string, baseUrl: string | undefined, windows?: Record<string, number>): void {
    for (const [model, size] of Object.entries(windows ?? {})) {
      this.windows.set(this.key(provider, baseUrl, model), size);
    }
  }

  get(provider: string, baseUrl: string | undefined, model: string): number | undefined {
    return this.windows.get(this.key(provider, baseUrl, model));
  }

  private key(provider: string, baseUrl: string | undefined, model: string): string {
    return `${provider}|${(baseUrl ?? "").replace(/\/+$/, "")}|${model}`;
  }
}
