import type { Database } from "bun:sqlite";
import {
  BaseCheckpointSaver,
  WRITES_IDX_MAP,
  compareWritesSortKeys,
  copyCheckpoint,
  getCheckpointId,
  writesSortKey,
} from "@langchain/langgraph-checkpoint";
import type {
  ChannelVersions,
  Checkpoint,
  CheckpointListOptions,
  CheckpointMetadata,
  CheckpointPendingWrite,
  CheckpointTuple,
  PendingWrite,
} from "@langchain/langgraph-checkpoint";
import type { RunnableConfig } from "@langchain/core/runnables";

// 基于 bun:sqlite 的持久化 checkpointer。
//
// 官方 @langchain/langgraph-checkpoint-sqlite 依赖 better-sqlite3（native addon）
// 在 bun 下无法安装（见 docs/architecture.md §2.2），故用 bun 内置 bun:sqlite
// 自实现 BaseCheckpointSaver，接口与 MemorySaver 对齐，序列化沿用
// langgraph 内置的 JsonPlusSerializer。
//
// 表结构参考 langgraph 官方 sqlite 架构（checkpoints + checkpoint_writes）。
// 注意：bun:sqlite 为同步 API，langgraph 回调是 async 的，这里直接 await 同步结果。

interface SqlCheckpointRow {
  thread_id: string;
  checkpoint_ns: string;
  checkpoint_id: string;
  parent_checkpoint_id: string | null;
  checkpoint: string;
  metadata: string;
}

interface SqlWriteRow {
  task_id: string;
  idx: number;
  channel: string;
  value: string;
  task_path: string | null;
}

/** checkpoint_ns 默认值（与 langgraph 约定一致：v1 前为空串表示根命名空间）。 */
const DEFAULT_NS = "";

/**
 * langgraph `BaseCheckpointSaver` 的 bun:sqlite 实现：持久化图状态与挂起写入。
 *
 * 用途：让会话在进程重启/崩溃后仍能从 checkpoint 恢复（thread_id = 会话 id）。
 * 用法（配合 buildGraph）：
 * ```ts
 * const db = openDatabase("~/.agent-platform/agent.db");
 * const graph = buildGraph(model, new BunSqliteCheckpointer(db));
 * ```
 */
export class BunSqliteCheckpointer extends BaseCheckpointSaver {
  constructor(private db: Database) {
    super();
    this.databaseInit();
  }

  private databaseInit(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS checkpoints (
        thread_id TEXT NOT NULL,
        checkpoint_ns TEXT NOT NULL DEFAULT '',
        checkpoint_id TEXT NOT NULL,
        parent_checkpoint_id TEXT,
        checkpoint TEXT NOT NULL,
        metadata TEXT NOT NULL,
        PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
      );
      CREATE TABLE IF NOT EXISTS checkpoint_writes (
        thread_id TEXT NOT NULL,
        checkpoint_ns TEXT NOT NULL DEFAULT '',
        checkpoint_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        idx INTEGER NOT NULL,
        channel TEXT NOT NULL,
        value TEXT NOT NULL,
        task_path TEXT,
        PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
      );
      CREATE INDEX IF NOT EXISTS idx_checkpoints_thread ON checkpoints (thread_id, checkpoint_ns, checkpoint_id);
    `);
  }

  private ns(config: RunnableConfig): string {
    return (config.configurable?.checkpoint_ns as string | undefined) ?? DEFAULT_NS;
  }

  private tid(config: RunnableConfig): string {
    const t = config.configurable?.thread_id;
    if (typeof t !== "string" || !t) {
      throw new Error('缺少 thread_id（checkpointer 需要 config.configurable.thread_id 才能定位会话）。');
    }
    return t;
  }

  private async _deserializeCheckpoint(row: SqlCheckpointRow): Promise<Checkpoint> {
    const ckpt = (await this.serde.loadsTyped("json", row.checkpoint)) as Checkpoint;
    return ckpt;
  }

  private async _deserializeMetadata(row: SqlCheckpointRow): Promise<CheckpointMetadata> {
    return (await this.serde.loadsTyped("json", row.metadata)) as CheckpointMetadata;
  }

  private _orderedWrites(rows: SqlWriteRow[]): Promise<CheckpointPendingWrite[]> {
    const keyed = rows.map((r) => ({
      key: writesSortKey(r.task_path ?? "", r.task_id, r.idx),
      row: r,
    }));
    keyed.sort((a, b) => compareWritesSortKeys(a.key, b.key));
    return Promise.all(
      keyed.map(async ({ row }) => [
        row.task_id,
        row.channel,
        await this.serde.loadsTyped("json", row.value),
      ] as CheckpointPendingWrite),
    );
  }

  private _loadWrites(
    threadId: string,
    ns: string,
    checkpointId: string,
  ): SqlWriteRow[] {
    const q = this.db.query<SqlWriteRow, [string, string, string]>(
      `SELECT task_id, idx, channel, value, task_path
       FROM checkpoint_writes
       WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?
       ORDER BY task_id, idx`,
    );
    return q.all(threadId, ns, checkpointId);
  }

  /**
   * 取某个 checkpoint 元组（langgraph 恢复会话的入口）：
   * 指定 checkpoint_id 取定点快照，否则取该 thread 的最新一条并带上挂起写入。
   * @param config 需含 `configurable.thread_id`；可带 `checkpoint_id`/`checkpoint_ns` 定位。
   * @returns 快照元组；线程不存在返回 `undefined`。
   */
  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    const threadId = this.tid(config);
    const checkpointNs = this.ns(config);
    const checkpointId = getCheckpointId(config);

    let row: SqlCheckpointRow | undefined;
    if (checkpointId) {
      const q = this.db.query<SqlCheckpointRow, [string, string, string]>(
        `SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, checkpoint, metadata
         FROM checkpoints WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?`,
      );
      row = q.get(threadId, checkpointNs, checkpointId) ?? undefined;
    } else {
      const q = this.db.query<SqlCheckpointRow, [string, string]>(
        `SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, checkpoint, metadata
         FROM checkpoints WHERE thread_id = ? AND checkpoint_ns = ?
         ORDER BY checkpoint_id DESC LIMIT 1`,
      );
      row = q.get(threadId, checkpointNs) ?? undefined;
    }
    if (!row) return undefined;

    const checkpoint = await this._deserializeCheckpoint(row);
    const metadata = await this._deserializeMetadata(row);
    const writes = this._loadWrites(threadId, checkpointNs, row.checkpoint_id);
    const pendingWrites = await this._orderedWrites(writes);

    const parentConfig = row.parent_checkpoint_id
      ? {
          configurable: {
            thread_id: threadId,
            checkpoint_ns: checkpointNs,
            checkpoint_id: row.parent_checkpoint_id,
          },
        }
      : undefined;

    return {
      config: {
        configurable: {
          thread_id: threadId,
          checkpoint_ns: checkpointNs,
          checkpoint_id: row.checkpoint_id,
        },
      },
      checkpoint,
      metadata,
      pendingWrites,
      parentConfig,
    };
  }

  /**
   * 遍历 checkpoint（langgraph 版 `list_chunks`）：默认全库扫描。
   * @param options 支持 `before`（仅取更旧的）、`filter`（元数据过滤）、`limit` 截断。
   */
  async *list(
    config: RunnableConfig,
    options?: CheckpointListOptions,
  ): AsyncGenerator<CheckpointTuple> {
    const opts = options ?? {};
    const before = opts.before;
    const filter = opts.filter;
    let limit = opts.limit;
    const threadIds = config.configurable?.thread_id
      ? [config.configurable.thread_id as string]
      : this.db.query<{ thread_id: string }, []>('SELECT DISTINCT thread_id FROM checkpoints').all().map((r) => r.thread_id);
    const configNs = config.configurable?.checkpoint_ns;
    const configId = config.configurable?.checkpoint_id;

    for (const threadId of threadIds) {
      const rowQ = this.db.query<SqlCheckpointRow, [string]>(
        `SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, checkpoint, metadata
         FROM checkpoints WHERE thread_id = ?
         ORDER BY checkpoint_ns, checkpoint_id DESC`,
      );
      for (const row of rowQ.all(threadId)) {
        if (configNs !== undefined && row.checkpoint_ns !== configNs) continue;
        if (configId && row.checkpoint_id !== configId) continue;
        if (before?.configurable?.checkpoint_id && row.checkpoint_id >= before.configurable.checkpoint_id) continue;
        const metadata = await this._deserializeMetadata(row);
        if (
          filter &&
          !Object.entries(filter).every(([k, v]) => (metadata as Record<string, unknown>)[k] === v)
        )
          continue;
        if (limit !== undefined) {
          if (limit <= 0) break;
          limit -= 1;
        }
        const checkpoint = await this._deserializeCheckpoint(row);
        const pendingWrites = await this._orderedWrites(this._loadWrites(threadId, row.checkpoint_ns, row.checkpoint_id));
        const parentConfig = row.parent_checkpoint_id
          ? { configurable: { thread_id: threadId, checkpoint_ns: row.checkpoint_ns, checkpoint_id: row.parent_checkpoint_id } }
          : undefined;
        yield { config: { configurable: { thread_id: threadId, checkpoint_ns: row.checkpoint_ns, checkpoint_id: row.checkpoint_id } }, checkpoint, metadata, pendingWrites, parentConfig };
      }
    }
  }

  /**
   * 写入一个 checkpoint（每个图步骤结束落一次盘）。
   * 幂等：同 (thread, ns, id) 重复写入按 `ON CONFLICT ... DO UPDATE` 覆盖。
   * @returns 新 checkpoint 的指向配置（后续步骤把 `checkpoint_id` 挂在 config 上）。
   */
  async put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
    _newVersions: ChannelVersions,
  ): Promise<RunnableConfig> {
    const threadId = this.tid(config);
    const checkpointNs = this.ns(config);

    const prepared = copyCheckpoint(checkpoint);
    const [[, serializedCheckpoint], [, serializedMetadata]] = await Promise.all([
      this.serde.dumpsTyped(prepared),
      this.serde.dumpsTyped(metadata),
    ]);

    const stmt = this.db.query(
      `INSERT INTO checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, checkpoint, metadata)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (thread_id, checkpoint_ns, checkpoint_id) DO UPDATE SET
         parent_checkpoint_id = excluded.parent_checkpoint_id,
         checkpoint = excluded.checkpoint,
         metadata = excluded.metadata`,
    );
    stmt.run(
      threadId,
      checkpointNs,
      checkpoint.id,
      (config.configurable?.checkpoint_id as string | undefined) ?? null,
      serializedCheckpoint,
      serializedMetadata,
    );

    return {
      configurable: {
        thread_id: threadId,
        checkpoint_ns: checkpointNs,
        checkpoint_id: checkpoint.id,
      },
    };
  }

  /**
   * 写入挂起的通道写入（interrupt 前后节点的部分写入在此暂存）。
   * 每个 (task_id, channel) 的写入键序由 langgraph 的 `WRITES_IDX_MAP` 决定，
   * 保证与 `MemorySaver` 语义一致。
   */
  async putWrites(
    config: RunnableConfig,
    writes: PendingWrite[],
    taskId: string,
    taskPath?: string,
  ): Promise<void> {
    const threadId = this.tid(config);
    const checkpointNs = this.ns(config);
    const checkpointId = config.configurable?.checkpoint_id;
    if (typeof checkpointId !== "string") {
      throw new Error('putWrites 缺少 "checkpoint_id"（config.configurable.checkpoint_id）。');
    }

    const items = writes.map(([channel, value], idx) => ({
      channel,
      value,
      idx: WRITES_IDX_MAP[channel] ?? idx,
    }));
    await this.writeBatch(threadId, checkpointNs, checkpointId, taskId, taskPath, items);
  }

  /**
   * 批量写入挂起写记录。已存在的 (task_id, idx) 跳过（重放保护），
   * 与 MemorySaver 的语义一致。bun:sqlite 为同步 API，逐条执行即可。
   */
  private async writeBatch(
    threadId: string,
    checkpointNs: string,
    checkpointId: string,
    taskId: string,
    taskPath: string | undefined,
    items: { channel: string; value: unknown; idx: number }[],
  ): Promise<void> {
    const existsQ = this.db.query<{ n: number }, [string, string, string, string, number]>(
      `SELECT COUNT(*) AS n FROM checkpoint_writes
       WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ? AND task_id = ? AND idx = ?`,
    );
    const insert = this.db.query(
      `INSERT INTO checkpoint_writes (thread_id, checkpoint_ns, checkpoint_id, task_id, idx, channel, value, task_path)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    await Promise.all(
      items.map(async ({ channel, value, idx }) => {
        const existing = existsQ.get(threadId, checkpointNs, checkpointId, taskId, idx);
        if (existing && existing.n > 0) return;
        const [, serializedValue] = await this.serde.dumpsTyped(value);
        insert.run(threadId, checkpointNs, checkpointId, taskId, idx, channel, serializedValue, taskPath ?? null);
      }),
    );
  }

  /**
   * 删除某线程的全部 checkpoint（会话删除/重置时用）。
   *
   * @param threadId 会话 id。
   */
  async deleteThread(threadId: string): Promise<void> {
    this.db.query(`DELETE FROM checkpoints WHERE thread_id = ?`).run(threadId);
    this.db.query(`DELETE FROM checkpoint_writes WHERE thread_id = ?`).run(threadId);
  }
}