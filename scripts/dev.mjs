import { spawn } from 'node:child_process'
import { parseEnv } from 'node:util'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'

// Read only the backend address here. Server credentials stay in the server process.
let fileEnv = {}
try {
  fileEnv = parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8'))
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}
const port = process.env.PORT ?? fileEnv.PORT ?? '8788'
const serverHost = process.env.HOST ?? fileEnv.HOST ?? '127.0.0.1'
const proxyHost = ['0.0.0.0', '::'].includes(serverHost) ? '127.0.0.1' : serverHost
const host = proxyHost.includes(':') ? `[${proxyHost}]` : proxyHost
const children = []
const startup = new AbortController()
let stopping = false
function stop(code = 0) {
  if (stopping) return
  stopping = true
  startup.abort()
  process.exitCode = code
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM')
  const timer = setTimeout(() => {
    for (const child of children) if (child.exitCode === null) child.kill('SIGKILL')
  }, 6000)
  timer.unref()
}
function launch(args, options = {}) {
  const child = spawn(process.execPath, args, { stdio: 'inherit', ...options })
  children.push(child)
  child.once('error', error => {
    console.error(error.message)
    stop(1)
  })
  child.once('exit', (code, signal) => {
    if (!stopping) stop(code ?? (signal ? 1 : 0))
  })
}
process.once('SIGINT', () => stop())
process.once('SIGTERM', () => stop())

try {
  const portNumber = Number(port)
  if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535)
    throw new Error('后端 PORT 必须为 1 到 65535 之间的整数。')
  // Node watch stays alive when its child fails. Check before starting either app.
  await new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen({ host: serverHost, port: portNumber, exclusive: true }, () => {
      probe.close(error => error ? reject(error) : resolve())
    })
  })
  if (!stopping) {
    launch(['--env-file-if-exists=.env', '--import', 'tsx', '--watch', 'server/server.ts'])
    const deadline = Date.now() + 15_000
    let ready = false
    while (!stopping && Date.now() < deadline) {
      try {
        const response = await fetch(`http://${host}:${port}/health`, {
          signal: AbortSignal.any([startup.signal, AbortSignal.timeout(500)]),
        })
        await response.arrayBuffer()
        if (response.ok) { ready = true; break }
      } catch {}
      await delay(100, undefined, { signal: startup.signal })
    }
    if (!stopping && !ready) throw new Error('后端未能启动，请检查上方服务端错误信息。')
    if (!stopping) launch(['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5174', ...process.argv.slice(2)], {
      env: { ...process.env, API_PROXY_TARGET: process.env.API_PROXY_TARGET ?? `http://${host}:${port}` },
    })
  }
} catch (error) {
  if (!stopping) {
    console.error(error.code === 'EADDRINUSE'
      ? `后端端口 ${serverHost}:${port} 已被占用。请先停止已有的开发服务，或修改 .env 中的 PORT。`
      : error.message)
    stop(1)
  }
}
