import type { Database } from "bun:sqlite";
import type { SessionMeta } from "@agent-platform/shared";

// 会话索引存储：左侧会话列表的数据源。
//
// 职责边界：
// - 存什么：会话的元数据（id/标题/工作区/时间/置顶）。
// - 不存什么：对话内容由 checkpointer 负责（checkpoints / checkpoint_writes 表），
//   这里只维护清单与排序所需的字段，避免双写歧义。

/** 数据库行形态（pinned 以 0/1 存储）。 */
interface SessionRow {
  id: string;
  title: string;
  workspace: string | null;
  created_at: string;
  last_active_at: string;
  pinned: number;
}

export class SessionStore {
  constructor(private db: Database) {
    this.init();
  }

  /** 建表（幂等）+ 旧库迁移：缺 `pinned` 列则补上。 */
  private init(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        workspace TEXT,
        created_at TEXT NOT NULL,
        last_active_at TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0
      );
    `);
    const cols = this.db.query<{ name: string }, []>("PRAGMA table_info(sessions)").all();
    if (!cols.some((c) => c.name === "pinned")) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0");
    }
  }

  /**
   * 插入或按主键更新一条会话元数据（`ON CONFLICT` 只更新可变字段）。
   *
   * @param meta 会话元数据；`id` 为主键。
   */
  upsert(meta: SessionMeta): void {
    this.db
      .query(
        `INSERT INTO sessions (id, title, workspace, created_at, last_active_at, pinned)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           workspace = excluded.workspace,
           last_active_at = excluded.last_active_at,
           pinned = excluded.pinned`,
      )
      .run(meta.id, meta.title, meta.workspace ?? null, meta.createdAt, meta.lastActiveAt, meta.pinned ? 1 : 0);
  }

  /**
   * 仅刷新 `last_active_at`（发起运行时调用，列表排序随之更新）。
   *
   * @param id 会话 id。
   */
  touch(id: string): void {
    this.db
      .query(`UPDATE sessions SET last_active_at = ? WHERE id = ?`)
      .run(new Date().toISOString(), id);
  }

  /**
   * 局部更新标题 / 置顶，只写传入的字段。
   *
   * @param id 会话 id。
   * @param patch 要修改的字段（标题与置顶互不影响）。
   * @returns 更新后的元数据；会话不存在返回 `undefined`。
   */
  update(id: string, patch: { title?: string; pinned?: boolean }): SessionMeta | undefined {
    if (patch.title !== undefined) {
      this.db.query(`UPDATE sessions SET title = ? WHERE id = ?`).run(patch.title, id);
    }
    if (patch.pinned !== undefined) {
      this.db.query(`UPDATE sessions SET pinned = ? WHERE id = ?`).run(patch.pinned ? 1 : 0, id);
    }
    return this.get(id);
  }

  /**
   * 删除一条会话索引行（checkpoints 由 runtime 一并清理）。
   *
   * @param id 会话 id。
   */
  delete(id: string): void {
    this.db.query(`DELETE FROM sessions WHERE id = ?`).run(id);
  }

  /**
   * 按 id 取单条会话。
   *
   * @param id 会话 id。
   * @returns 会话元数据；不存在返回 `undefined`（runtime 据此报"会话不存在"）。
   */
  get(id: string): SessionMeta | undefined {
    const row = this.db
      .query<SessionRow, [string]>(
        `SELECT id, title, workspace, created_at, last_active_at, pinned FROM sessions WHERE id = ?`,
      )
      .get(id);
    if (!row) return undefined;
    return this.toMeta(row);
  }

  /**
   * 列出全部会话。
   *
   * @returns 置顶优先，再按最近活跃倒序、创建倒序。
   */
  list(): SessionMeta[] {
    const rows = this.db
      .query<SessionRow, []>(
        `SELECT id, title, workspace, created_at, last_active_at, pinned FROM sessions
         ORDER BY pinned DESC, last_active_at DESC, created_at DESC`,
      )
      .all();
    return rows.map((r) => this.toMeta(r));
  }

  // 行 → DTO（contextCount 骨架恒为 0，统计逻辑未接）。
  private toMeta(r: SessionRow): SessionMeta {
    return {
      id: r.id,
      title: r.title,
      workspace: r.workspace ?? undefined,
      createdAt: r.created_at,
      lastActiveAt: r.last_active_at,
      contextCount: 0,
      pinned: r.pinned === 1,
    };
  }
}
