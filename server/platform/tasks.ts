import { randomUUID } from 'node:crypto'
import type { Database } from './database.js'
import { AppError } from './errors.js'

export type TaskStatus = 'queued' | 'running' | 'succeeded' | 'partial' | 'failed' | 'cancelled'
export interface Task {
  id: string
  type: string
  status: TaskStatus
  payload: unknown
  result: unknown
  error: string | null
  progress: number
  total: number
  message: string
  createdAt: string
  updatedAt: string
}
export interface TaskContext {
  signal: AbortSignal
  progress: (completed: number, total: number, message: string) => void
}
type Handler = (payload: unknown, context: TaskContext) => Promise<{ result: unknown; partial?: boolean }>
export class TaskQueue {
  private handlers = new Map<string, Handler>()
  private active = new Map<string, AbortController>()
  private timer: ReturnType<typeof setInterval>
  private closed = false
  private pending = new Set<Promise<void>>()
  constructor(
    private db: Database,
    readonly namespace: string,
    private concurrency = 2
  ) {
    // A restarted request can have been billed upstream. Keep completed checkpoints
    // and require explicit retry rather than silently issuing another paid request.
    db.connection
      .prepare("UPDATE platform_tasks SET status='failed',error=?,updated_at=? WHERE namespace=? AND status='running'")
      .run('服务已重启；已完成结果保留，请重试未完成部分。', new Date().toISOString(), namespace)
    this.timer = setInterval(() => this.pump(), 250)
    this.timer.unref()
  }
  register(type: string, handler: Handler) {
    this.handlers.set(type, handler)
  }
  create(type: string, payload: unknown): Task {
    if (!this.handlers.has(type)) throw new Error('Unregistered task')
    const id = randomUUID(),
      now = new Date().toISOString()
    this.db.connection
      .prepare(
        "INSERT INTO platform_tasks(id,namespace,type,status,payload,created_at,updated_at) VALUES(?,?,?,'queued',?,?,?)"
      )
      .run(id, this.namespace, type, JSON.stringify(payload), now, now)
    const task = this.get(id)
    this.event(task)
    queueMicrotask(() => this.pump())
    return task
  }
  get(id: string): Task {
    const row = this.db.connection
      .prepare('SELECT * FROM platform_tasks WHERE id=? AND namespace=?')
      .get(id, this.namespace)
    if (!row) throw new AppError('NOT_FOUND', '任务不存在。', 404)
    return {
      id: String(row.id),
      type: String(row.type),
      status: String(row.status) as TaskStatus,
      payload: JSON.parse(String(row.payload)) as unknown,
      result: row.result ? (JSON.parse(String(row.result)) as unknown) : null,
      error: row.error ? String(row.error) : null,
      progress: Number(row.progress),
      total: Number(row.total),
      message: String(row.message),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at)
    }
  }
  list() {
    return this.db.connection
      .prepare('SELECT id FROM platform_tasks WHERE namespace=? ORDER BY created_at DESC LIMIT 30')
      .all(this.namespace)
      .map((row) => this.get(String(row.id)))
  }
  events(id: string, after = 0) {
    this.get(id)
    return this.db.connection
      .prepare('SELECT sequence,data FROM platform_task_events WHERE task_id=? AND sequence>? ORDER BY sequence')
      .all(id, after)
      .map((row) => ({ id: Number(row.sequence), data: JSON.parse(String(row.data)) as Task }))
  }
  cancel(id: string) {
    const task = this.get(id)
    if (task.status === 'queued' || task.status === 'running') {
      this.active.get(id)?.abort()
      this.update(id, { status: 'cancelled', message: '已停止，完成的内容已保留。' })
    }
    return this.get(id)
  }
  retry(id: string) {
    const task = this.get(id)
    if (!['failed', 'partial', 'cancelled'].includes(task.status))
      throw new AppError('TASK_ACTIVE', '该任务无需重试。', 409)
    return this.create(task.type, task.payload)
  }
  private update(
    id: string,
    fields: Partial<Pick<Task, 'status' | 'result' | 'error' | 'progress' | 'total' | 'message'>>
  ) {
    const current = this.get(id),
      next = { ...current, ...fields, updatedAt: new Date().toISOString() }
    this.db.connection
      .prepare(
        'UPDATE platform_tasks SET status=?,result=?,error=?,progress=?,total=?,message=?,updated_at=? WHERE id=?'
      )
      .run(
        next.status,
        next.result === null ? null : JSON.stringify(next.result),
        next.error,
        next.progress,
        next.total,
        next.message,
        next.updatedAt,
        id
      )
    this.event(next)
  }
  private event(task: Task) {
    const row = this.db.connection
      .prepare('SELECT COALESCE(MAX(sequence),0)+1 AS next FROM platform_task_events WHERE task_id=?')
      .get(task.id)
    // payloads can contain private answers. Events expose state, never task payload.
    this.db.connection
      .prepare('INSERT INTO platform_task_events VALUES(?,?,?)')
      .run(task.id, Number(row?.next ?? 1), JSON.stringify({ ...task, payload: undefined }))
  }
  private pump() {
    if (this.closed) return
    const rows = this.db.connection
      .prepare("SELECT id FROM platform_tasks WHERE namespace=? AND status='queued' ORDER BY created_at LIMIT ?")
      .all(this.namespace, Math.max(0, this.concurrency - this.active.size))
    for (const row of rows) {
      const promise = this.run(String(row.id))
      this.pending.add(promise)
      void promise.finally(() => this.pending.delete(promise)).catch(() => {})
    }
  }
  private async run(id: string) {
    const task = this.get(id),
      handler = this.handlers.get(task.type)
    if (!handler || this.active.has(id) || this.closed) return
    const controller = new AbortController()
    this.active.set(id, controller)
    this.update(id, { status: 'running', error: null })
    try {
      const outcome = await handler(task.payload, {
        signal: controller.signal,
        progress: (progress, total, message) => {
          controller.signal.throwIfAborted()
          this.update(id, { progress, total, message })
        }
      })
      if (!controller.signal.aborted)
        this.update(id, {
          status: outcome.partial ? 'partial' : 'succeeded',
          result: outcome.result,
          message: outcome.partial ? '部分内容需要重试。' : '已完成'
        })
    } catch (error) {
      if (!controller.signal.aborted)
        this.update(id, {
          status: 'failed',
          error: error instanceof AppError ? error.message : '模型任务未完成，请稍后重试。'
        })
    } finally {
      this.active.delete(id)
      if (!this.closed) queueMicrotask(() => this.pump())
    }
  }
  async close() {
    this.closed = true
    clearInterval(this.timer)
    for (const [id, controller] of this.active) {
      controller.abort()
      if (this.get(id).status === 'running')
        this.update(id, { status: 'failed', error: '服务正在停止；已保存内容保留，可重新发起。' })
    }
    await Promise.allSettled(this.pending)
  }
}
