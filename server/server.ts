import { resolve } from 'node:path'
import { serve } from '@hono/node-server'
import { readConfig } from './config.js'
import { createApp } from './app.js'
import { createEnglishModule } from './english/module.js'

const config = readConfig(process.env)
const english = createEnglishModule(config, {
  databasePath: config.ENGLISH_DATABASE === ':memory:' ? ':memory:' : resolve(config.ENGLISH_DATABASE),
})
const app = createApp(config, english)
const server = serve({ fetch: app.fetch, hostname: config.HOST, port: config.PORT }, info => {
  console.log(`learn-english-with-ai (${config.AI_MODE}) http://${config.HOST}:${info.port}`)
})
server.once('error', (error: NodeJS.ErrnoException) => {
  console.error(error.code === 'EADDRINUSE'
    ? `后端端口 ${config.HOST}:${config.PORT} 已被占用，请停止已有服务或修改 PORT。`
    : `后端启动失败：${error.message}`)
  void english.close().finally(() => process.exit(1))
})
let shuttingDown = false
function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  const timeout = setTimeout(() => process.exit(1), 5000)
  timeout.unref()
  const stopping = english.queue.close()
  server.close(() => {
    void stopping.then(() => {
      english.db.close()
      clearTimeout(timeout)
      process.exit(0)
    }, () => process.exit(1))
  })
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
