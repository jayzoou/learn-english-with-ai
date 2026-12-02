export interface Task {
  id: string
  type: string
  status: 'queued' | 'running' | 'succeeded' | 'partial' | 'failed' | 'cancelled'
  result: Record<string, unknown> | null
  error: string | null
  progress: number
  total: number
  message: string
  createdAt: string
}
export class ApiError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number,
  ) {
    super(message)
  }
}
const base = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, '') ?? ''
export async function api<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const headers: Record<string, string> = {}
  const token = sessionStorage.getItem('english-access-token')
  if (token) headers.Authorization = 'Bearer ' + token
  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json'
    headers['Idempotency-Key'] = crypto.randomUUID()
  }
  const response = await fetch(base + '/api/english/v1' + path, {
    method,
    headers,
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    signal,
  })
  const contentType = response.headers.get('content-type') ?? ''
  if (!contentType.includes('application/json'))
    throw new ApiError(
      '后端未返回 JSON，请确认学习服务已启动及代理地址正确。',
      'CONNECTION_ERROR',
      response.status,
    )
  const data = (await response.json()) as { error?: { message: string; code: string } }
  if (!response.ok)
    throw new ApiError(
      data.error?.message ?? '请求失败，请稍后重试。',
      data.error?.code ?? 'REQUEST_FAILED',
      response.status,
    )
  return data as T
}
export function download(name: string, text: string, mime = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type: mime }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
