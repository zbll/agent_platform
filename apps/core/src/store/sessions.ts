import { Database } from "bun:sqlite";
import type { SessionMeta } from "@agent-platform/shared";

/**
 * 会话索引存储。会话清单跨重启持久化在这里；
 * 对话内容本身由 checkpointer 存（checkpoints 表），这里只存元数据。
 */
export class SessionStore {
  constructor(private db: Database) {
    this.init();
  }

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

  touch(id: string): void {
    this.db
      .query(`UPDATE sessions SET last_active_at = ? WHERE id = ?`)
      .run(new Date().toISOString(), id);
  }

  get(id: string): SessionMeta | undefined {
    const row = this.db
      .query<{ id: string; title: string; workspace: string | null; created_at: string; last_active_at: string }, [string]>(
        `SELECT id, title, workspace, created_at, last_active_at FROM sessions WHERE id = ?`,
      )
      .get(id);
    if (!row) return undefined;
    return this.toMeta(row);
  }

  list(): SessionMeta[] {
    const rows = this.db
      .query<{ id: string; title: string; workspace: string | null; created_at: string; last_active_at: string }, []>(
        `SELECT id, title, workspace, created_at, last_active_at FROM sessions ORDER BY last_active_at DESC, created_at DESC`,
      )
      .all();
    return rows.map((r) => this.toMeta(r));
  }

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