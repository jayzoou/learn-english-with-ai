import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { bodyLimit } from 'hono/body-limit'
import type { Config } from './config.js'
import type { EnglishModule } from './english/module.js'
import { isAllowedOrigin } from './origins.js'

export function createApp(config: Config, english: EnglishModule) {
  const app = new Hono<{ Variables: { requestId: string } }>()
  app.use('*', async (c, next) => {
    c.set('requestId', randomUUID())
    c.header('X-Request-Id', c.get('requestId'))
    const origin = c.req.header('Origin')
    if (origin && !isAllowedOrigin(origin, config))
      return c.json({ error: { code: 'ORIGIN_DENIED', message: '来源未被允许。', requestId: c.get('requestId') } }, 403)
    await next()
  })
  app.use('*', cors({
    origin: origin => isAllowedOrigin(origin, config) ? origin : undefined,
    allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Idempotency-Key', 'Authorization', 'Last-Event-ID'],
    exposeHeaders: ['X-Request-Id'],
  }))
  app.use('/api/*', bodyLimit({
    maxSize: 128 * 1024,
    onError: c => c.json({ error: { code: 'BODY_TOO_LARGE', message: '请求内容过大。', requestId: c.get('requestId') } }, 413),
  }))
  app.get('/health', c => c.json({ status: 'ok', mode: config.AI_MODE, contractVersion: '1' }))
  app.route('/api/english/v1', english.app)
  app.notFound(c => c.json({ error: { code: 'NOT_FOUND', message: '接口不存在。', requestId: c.get('requestId') } }, 404))
  return app
}
