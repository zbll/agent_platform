import { Database } from "bun:sqlite";
import type { SessionMeta } from "@agent-platform/shared";

/**
 * 会话索引存储：左侧会话列表的数据源。
 *
 * 职责边界：
 * - **存什么**：会话的元数据（id/标题/工作区/时间）。
 * - **不存什么**：对话内容由 checkpointer 负责（checkpoints / checkpoint_writes
 *   表），这里只维护清单与排序所需的字段，避免双写歧义。
 *
 * 骨架阶段保持最简单形态（upsert/touch/get/list），自动标题、contextCount
 * 这类增强暂不在此实现（见 roadmap）。
 */
export class SessionStore {
  constructor(private db: Database) {
    this.init();
  }

  /** 建表（幂等）：workspace 允许 NULL，时间字段一律 ISO 8601 文本。 */
  private init(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        workspace TEXT,
        created_at TEXT NOT NULL,
        last_active_at TEXT NOT NULL
      );
    `);
  }

  /** 插入或按主键更新一条会话元数据（`ON CONFLICT` 只更新可变字段）。 */
  upsert(meta: SessionMeta): void {
    this.db
      .query(
        `INSERT INTO sessions (id, title, workspace, created_at, last_active_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           workspace = excluded.workspace,
           last_active_at = excluded.last_active_at`,
      )
      .run(meta.id, meta.title, meta.workspace ?? null, meta.createdAt, meta.lastActiveAt);
  }

  /** 仅刷新 `last_active_at`（发起运行时调用，列表排序随之更新）。 */
  touch(id: string): void {
    this.db
      .query(`UPDATE sessions SET last_active_at = ? WHERE id = ?`)
      .run(new Date().toISOString(), id);
  }

  /** 按 id 取单条；不存在返回 `undefined`（runtime 据此报"会话不存在"）。 */
  get(id: string): SessionMeta | undefined {
    const row = this.db
      .query<{ id: string; title: string; workspace: string | null; created_at: string; last_active_at: string }, [string]>(
        `SELECT id, title, workspace, created_at, last_active_at FROM sessions WHERE id = ?`,
      )
      .get(id);
    if (!row) return undefined;
    return this.toMeta(row);
  }

  /** 列出全部会话，按最近活跃倒序、再按创建倒序（前端左侧列表顺序）。 */
  list(): SessionMeta[] {
    const rows = this.db
      .query<{ id: string; title: string; workspace: string | null; created_at: string; last_active_at: string }, []>(
        `SELECT id, title, workspace, created_at, last_active_at FROM sessions ORDER BY last_active_at DESC, created_at DESC`,
      )
      .all();
    return rows.map((r) => this.toMeta(r));
  }

  /** 行 → DTO（`contextCount` 骨架恒为 0，统计逻辑未接）。 */
  private toMeta(r: { id: string; title: string; workspace: string | null; created_at: string; last_active_at: string }): SessionMeta {
    return {
      id: r.id,
      title: r.title,
      workspace: r.workspace ?? undefined,
      createdAt: r.created_at,
      lastActiveAt: r.last_active_at,
      contextCount: 0,
    };
  }
}