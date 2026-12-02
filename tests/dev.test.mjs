import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer, connect } from 'node:net'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const token = 'development-startup-regression-test-token'
async function listener() {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server
}
async function close(server) {
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
}
async function availablePort() {
  const server = await listener()
  const port = server.address().port
  await close(server)
  return port
}
function start(backendPort, frontendPort) {
  let logs = ''
  const env = {
    ...process.env,
    NODE_ENV: 'development', AI_MODE: 'mock', HOST: '127.0.0.1', PORT: String(backendPort),
    ENGLISH_DATABASE: ':memory:', ENGLISH_ACCESS_TOKEN: token,
  }
  delete env.API_PROXY_TARGET
  const child = spawn(process.execPath, ['scripts/dev.mjs', '--port', String(frontendPort), '--strictPort'], {
    cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', chunk => { logs += chunk })
  child.stderr.on('data', chunk => { logs += chunk })
  return { child, logs: () => logs }
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit', { signal: AbortSignal.timeout(8000) })
  child.kill('SIGTERM')
  await exited
}
function listening(port) {
  return new Promise(resolve => {
    const socket = connect({ host: '127.0.0.1', port })
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => resolve(false))
  })
}

test('an occupied backend port exits without starting the frontend or disturbing its owner', { timeout: 10_000 }, async t => {
  const occupied = await listener()
  t.after(() => close(occupied))
  const backendPort = occupied.address().port
  const frontendPort = await availablePort()
  const { child, logs } = start(backendPort, frontendPort)
  t.after(() => stop(child))
  const [code] = await once(child, 'exit', { signal: AbortSignal.timeout(5000) })
  assert.equal(code, 1, logs())
  assert.match(logs(), /已被占用/)
  assert.equal(await listening(frontendPort), false)
  assert.equal(occupied.listening, true)
})

test('unified startup connects the proxy and releases both ports when stopped', { timeout: 20_000 }, async t => {
  const backendPort = await availablePort()
  const frontendPort = await availablePort()
  const { child, logs } = start(backendPort, frontendPort)
  t.after(() => stop(child))
  let ready = false
  for (let attempt = 0; attempt < 100; attempt++) {
    assert.equal(child.exitCode, null, logs())
    try {
      const response = await fetch(`http://127.0.0.1:${frontendPort}/api/english/v1/status`, {
        headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(300),
      })
      if (response.ok && (await response.json()).mode === 'mock') { ready = true; break }
    } catch {}
    await delay(100)
  }
  assert.ok(ready, logs())
  await stop(child)
  assert.equal(child.exitCode, 0, logs())
  assert.equal(await listening(backendPort), false)
  assert.equal(await listening(frontendPort), false)
})
