import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { JSDOM, VirtualConsole } from 'jsdom'
import { build } from 'esbuild'
import { within, waitFor } from '@testing-library/dom'
import userEvent from '@testing-library/user-event'

let folder, server, bundle
before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'english-ui-'))
  server = spawn(process.execPath, ['--import', 'tsx', 'server/server.ts'], {
    cwd: resolve('.'),
    env: {
      ...process.env,
      AI_MODE: 'mock',
      NODE_ENV: 'development',
      PORT: '8893',
      HOST: '127.0.0.1',
      ENGLISH_DATABASE: join(folder, 'test.sqlite'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let ready = false,
    logs = ''
  server.stdout.on('data', (chunk) => {
    logs += chunk.toString()
  })
  server.stderr.on('data', (chunk) => {
    logs += chunk.toString()
  })
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw new Error(logs)
    try {
      const response = await fetch('http://127.0.0.1:8893/health')
      if (response.ok) {
        ready = true
        break
      }
    } catch {}
    await delay(50)
  }
  assert.ok(ready, logs)
  const result = await build({
    entryPoints: ['src/main.tsx'],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    loader: { '.css': 'empty' },
    jsx: 'automatic',
    define: {
      'import.meta.env.VITE_API_BASE_URL': JSON.stringify('http://127.0.0.1:8893'),
      'process.env.NODE_ENV': JSON.stringify('test'),
    },
  })
  bundle = result.outputFiles[0].text
})
after(async () => {
  if (server?.exitCode === null) {
    const exited = new Promise((resolveExit) => server.once('exit', resolveExit))
    server.kill('SIGTERM')
    await exited
  }
  if (folder) await rm(folder, { recursive: true, force: true })
})
async function app(browserFetch = fetch) {
  const errors = [],
    virtualConsole = new VirtualConsole()
  virtualConsole.on('jsdomError', (error) => errors.push(error.message))
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost:5174/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    virtualConsole,
  })
  dom.window.fetch = browserFetch
  Object.defineProperty(dom.window.crypto, 'randomUUID', { value: randomUUID })
  dom.window.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  dom.window.eval(bundle)
  const q = within(dom.window.document.body),
    user = userEvent.setup({ document: dom.window.document })
  const until = (fn) => waitFor(fn, { container: dom.window.document, timeout: 12000 })
  await until(() =>
    assert.equal(
      q.getByRole('button', { name: '使用示例材料', exact: true }).disabled,
      false,
      q.queryByRole('alert')?.textContent ?? 'The example material is still loading.',
    ),
  )
  return {
    dom,
    q,
    user,
    errors,
    until,
    async close() {
      dom.window.close()
      await delay(20)
    },
  }
}
test('full analysis reconnects to the same job and shows saved results before it finishes', async () => {
  let created = 0
  let polls = 0
  let finish
  const finalPoll = new Promise((resolve) => {
    finish = resolve
  })
  const ui = await app(async (url, options) => {
    const path = new URL(url).pathname
    if (path.endsWith('/analysis-jobs') && options?.method === 'POST') created += 1
    if (/\/jobs\/[^/]+$/.test(path)) {
      polls += 1
      if (polls === 1) throw new TypeError('Failed to fetch')
      if (polls === 2) {
        const events = await (await fetch(url + '/events')).text()
        const partialProgress = events
          .split('\n')
          .filter((line) => line.startsWith('data: '))
          .map((line) => JSON.parse(line.slice(6)))
          .find((task) => task.status === 'running' && task.progress === 1)
        assert.ok(partialProgress)
        return Response.json({ task: partialProgress })
      }
      await finalPoll
    }
    return fetch(url, options)
  })
  const { q, user, until } = ui
  try {
    await user.click(q.getByRole('button', { name: '使用示例材料', exact: true }))
    await until(() => q.getByRole('button', { name: '解析全文', exact: true }))
    await user.click(q.getByRole('button', { name: '解析全文', exact: true }))
    await until(() => assert.ok(q.getByText('进度连接中断，正在重连…')))
    await until(() => assert.ok(q.getByRole('heading', { name: '先抓住主干' })))
    assert.ok(q.getByRole('button', { name: '停止', exact: true }))
    finish()
    await until(() => assert.ok(q.getByText('全文解析和导学已保存。')))
    assert.ok(q.getByText('全文导学', { exact: true }))
    assert.ok(q.getByText('全文大意', { exact: true }))
    assert.ok(q.getByRole('heading', { name: '重点学什么' }))
    assert.ok(q.getByRole('heading', { name: '建议怎么学' }))
    await user.click(q.getByRole('button', { name: '查看第 2 句', exact: true }))
    const target = q.getByRole('button', { name: '选择第 2 句', exact: true })
    await until(() => assert.ok(target.closest('.sentence-line').classList.contains('selected')))
    assert.equal(ui.dom.window.document.activeElement, target)
    assert.ok(q.getByText('词组与实用句型', { exact: true }))
    assert.ok(q.getByRole('heading', { name: '本课作业' }))
    await user.click(q.getByRole('button', { name: '句型替换', exact: true }))
    await until(() => assert.ok(q.getByText('___ can lead to ___.', { exact: true })))
    await user.click(q.getByRole('button', { name: '开始作答', exact: true }))
    const firstAnswer = 'Daily practice can lead to improve your writing.'
    const editor = () => q.getByLabelText('你的英文作答')
    await until(() => assert.ok(editor()))
    await user.type(editor(), firstAnswer)
    await user.click(q.getByRole('button', { name: '提交作业', exact: true }))
    await until(() => assert.ok(q.getByRole('heading', { name: 'AI 批注', exact: true })))
    assert.ok(q.getByText('lead to improve', { exact: true }))
    assert.ok(q.getByText('AI 建议修改稿', { exact: true }))
    await user.click(q.getByRole('button', { name: '继续修改', exact: true }))
    await until(() => assert.ok(q.getByRole('heading', { name: '上一稿的 AI 批注', exact: true })))
    assert.equal(editor().value, firstAnswer)
    await user.click(q.getByRole('button', { name: '采用 AI 建议稿', exact: true }))
    assert.match(editor().value, /lead to improving/)
    await user.click(q.getByRole('button', { name: '提交修改稿', exact: true }))
    await until(() => assert.ok(q.getByText('历史作答与批注')))
    await user.click(q.getByRole('button', { name: '独立造句', exact: true }))
    await until(() => assert.ok(q.getByRole('button', { name: '开始作答', exact: true })))
    assert.ok(q.getByText(/团队合作能带来什么变化/))
    assert.equal(q.queryByLabelText('你的英文作答'), null)
    assert.equal(created, 1)
    assert.equal(q.queryByRole('alert'), null)
    assert.deepEqual(ui.errors, [])
  } finally {
    finish()
    await ui.close()
  }
})
test('UI and real HTTP module explain grammar relationships and support backtranslation revision', async () => {
  const ui = await app(),
    { q, user, until } = ui
  try {
    await user.click(q.getByRole('button', { name: '使用示例材料', exact: true }))
    await until(() => assert.ok(q.getByRole('button', { name: '解析当前句', exact: true })))
    await user.click(q.getByRole('button', { name: '解析当前句', exact: true }))
    await until(() => assert.ok(q.getByRole('heading', { name: '先抓住主干' })))
    assert.equal(q.queryByText('全文导学', { exact: true }), null)
    await user.click(q.getByRole('button', { name: 'article', exact: true }))
    await until(() =>
      assert.equal(ui.dom.window.document.querySelector('.word-meaning')?.textContent, '文章'),
    )
    const doc = ui.dom.window.document
    assert.ok(q.getByRole('heading', { name: '这个词所在的成分' }))
    assert.ok(q.getByRole('heading', { name: '指向这个词的结构' }))
    await user.click(q.getByRole('button', { name: '句子成分', exact: true }))
    const choices = () => within(q.getByRole('group', { name: '标注片段' }))
    const note = () => within(q.getByRole('region', { name: '当前标注详情' }))
    await user.click(choices().getByRole('button', { name: '后置定语', exact: true }))
    assert.ok(note().getByText('所选片段'))
    assert.ok(note().getByText('that you shared', { exact: true }))
    assert.ok(note().getByText('修饰对象'))
    assert.ok(note().getByText('article', { exact: true }))
    assert.match(note().getByText(/限定为你分享/).textContent, /修饰 article/)
    assert.deepEqual(
      Array.from(
        doc.querySelectorAll('.sentence-content .relation-highlight'),
        (item) => item.textContent,
      ),
      ['that', 'you', 'shared'],
    )
    assert.equal(doc.querySelector('.sentence-content .relation-host')?.textContent, 'article')
    await user.click(q.getByRole('button', { name: '从句', exact: true }))
    assert.equal(doc.querySelectorAll('.sentence-content .relation-host').length, 0)
    await user.click(q.getByRole('button', { name: 'why', exact: true }))
    assert.ok(note().getByText('why sleep matters', { exact: true }))
    assert.ok(note().getByText('explains', { exact: true }))
    assert.ok(note().getByText('结构上归入「主句」。'))
    await user.click(q.getByRole('button', { name: '清除高亮', exact: true }))
    assert.equal(doc.querySelectorAll('.sentence-content .relation-highlight').length, 0)
    assert.equal(doc.querySelectorAll('.sentence-content .relation-host').length, 0)
    assert.equal(q.queryByRole('button', { name: '生成关联训练', exact: true }), null)
    await user.click(q.getByRole('button', { name: '开始回译训练', exact: true }))
    await until(() => q.getByRole('button', { name: '获取 AI 引导', exact: true }))
    await user.click(q.getByRole('button', { name: '全部回译材料', exact: true }))
    const practice = within(ui.dom.window.document.querySelector('main'))
    await user.click(
      practice.getAllByRole('button', { name: /Small steps, meaningful progress/ })[0],
    )
    const guide = () => q.getByRole('button', { name: '获取 AI 引导', exact: true })
    await until(() => assert.equal(guide().disabled, false))
    await user.click(guide())
    await until(() => assert.ok(practice.getByText('你分享的那篇文章解释了睡眠为什么重要。')))
    assert.ok(q.getByText('AI 引导', { exact: true }))
    const reference = 'The article that you shared explains why sleep matters.'
    const firstDraft = 'The article you shared explain why sleep matters.'
    assert.equal(q.queryByText(reference, { exact: true }), null)
    assert.equal(q.queryByRole('button', { name: '对照英文原句', exact: true }), null)
    await user.type(q.getByLabelText('你的英文回译'), firstDraft)
    await user.click(q.getByRole('button', { name: '提交回译', exact: true }))
    await until(() => assert.ok(q.getByRole('heading', { name: 'AI 批注', exact: true })))
    assert.equal(doc.querySelector('.issue code')?.textContent, 'explain')
    assert.match(
      doc.querySelector('.grade-card .reference-box .english')?.textContent ?? '',
      /explains/,
    )
    await user.click(q.getByRole('button', { name: '对照英文原句', exact: true }))
    await until(() => assert.ok(q.getByText(reference, { exact: true })))
    await until(() =>
      assert.equal(q.getByRole('button', { name: '继续修改', exact: true }).disabled, false),
    )
    await user.click(q.getByRole('button', { name: '继续修改', exact: true }))
    await until(() => assert.ok(q.getByRole('heading', { name: '上一稿的 AI 批注', exact: true })))
    assert.equal(q.getByLabelText('你的英文回译').value, firstDraft)
    assert.equal(q.getByLabelText('你的英文回译').disabled, false)
    await user.clear(q.getByLabelText('你的英文回译'))
    await user.type(q.getByLabelText('你的英文回译'), reference)
    await user.click(q.getByRole('button', { name: '提交修改稿', exact: true }))
    await until(() => assert.equal(doc.querySelector('.quality-score strong')?.textContent, '100'))
    assert.match(doc.querySelector('.quality-score span')?.textContent ?? '', /演示分数/)
    assert.equal(
      doc.querySelector('.backtranslation-history summary')?.textContent,
      '历史译文与批注',
    )
    assert.match(
      doc.querySelector('.backtranslation-history')?.textContent ?? '',
      /you shared explain why/,
    )
    await user.click(q.getByRole('button', { name: '练习下一句', exact: true }))
    await until(() => assert.equal(guide().disabled, false))
    await user.click(guide())
    await until(() => assert.ok(q.getByText('当我们学习新事物时，大脑需要时间来建立联系。')))
    assert.equal(q.queryByRole('heading', { name: 'AI 批注', exact: true }), null)
    assert.equal(q.queryByRole('alert'), null)
    assert.deepEqual(ui.errors, [])
  } finally {
    await ui.close()
  }
})
test('UI autosave, revision inspection, atomic correction and continuation use the real HTTP backend', async () => {
  const ui = await app(),
    { q, user, until } = ui
  try {
    await user.click(q.getByRole('button', { name: '写作与修改', exact: true }))
    await until(() => assert.ok(q.getByRole('button', { name: '新建练笔', exact: true })))
    await user.click(q.getByRole('button', { name: '新建练笔', exact: true }))
    await until(() => assert.ok(q.getByLabelText('英文写作草稿')))
    await user.type(q.getByLabelText('英文写作草稿'), 'I is learning English.')
    await user.click(q.getByRole('button', { name: '检查这段文字', exact: true }))
    await until(() => assert.ok(q.getByRole('button', { name: '接受这项', exact: true })))
    await user.click(q.getByRole('button', { name: '接受这项', exact: true }))
    await until(() =>
      assert.equal(q.getByLabelText('英文写作草稿').value, 'I am learning English.'),
    )
    await user.click(q.getByRole('button', { name: '帮我续写一句', exact: true }))
    await until(() =>
      assert.equal(ui.dom.window.document.querySelectorAll('.continuation-list button').length, 3),
    )
    await user.click(ui.dom.window.document.querySelector('.continuation-list button'))
    await until(() =>
      assert.match(q.getByLabelText('英文写作草稿').value, /I am learning English\. What matters/),
    )
    await user.click(q.getByRole('button', { name: '版本历史', exact: true }))
    await until(() => assert.ok(q.getByRole('heading', { name: '历史版本', exact: true })))
    assert.equal(q.queryByRole('alert'), null)
    assert.deepEqual(ui.errors, [])
  } finally {
    await ui.close()
  }
})
test('UI imports, moves and filters materials by folder and saves a learning note', async () => {
  const ui = await app(),
    { q, user, until } = ui
  try {
    const main = within(ui.dom.window.document.querySelector('main'))
    const filter = () => main.getByLabelText('按目录查看')
    const option = (label) => within(filter()).getByRole('option', { name: label })
    const addFolder = async (title) => {
      await user.click(main.getByRole('button', { name: '新建目录', exact: true }))
      await user.type(q.getByLabelText('目录名称'), title)
      await user.click(q.getByRole('button', { name: '保存目录', exact: true }))
      await until(() => assert.equal(filter().selectedOptions[0].textContent, title + ' (0)'))
    }
    await addFolder('新闻')
    await addFolder('随笔')
    const essayId = option('随笔 (0)').value
    await user.selectOptions(filter(), option('新闻 (0)'))
    const newsId = filter().value
    await user.click(q.getByRole('button', { name: '添加学习材料', exact: true }))
    assert.equal(q.getByLabelText('所属目录').value, newsId)
    await user.type(q.getByLabelText('材料标题'), 'My own material')
    await user.type(q.getByLabelText('英文原文'), 'Small steps can make a difference.')
    await user.click(q.getByRole('button', { name: '保存材料', exact: true }))
    await until(() => assert.ok(main.getByRole('heading', { name: 'My own material' })))
    assert.ok(main.getByText('新闻', { exact: true }))
    await user.click(main.getByRole('button', { name: '移动目录', exact: true }))
    await user.selectOptions(q.getByLabelText('所属目录'), essayId)
    await user.click(q.getByRole('button', { name: '保存分类', exact: true }))
    await until(() => assert.ok(main.getByText('随笔', { exact: true })))
    await user.click(main.getByRole('button', { name: '返回材料库', exact: true }))
    await until(() => assert.equal(filter().selectedOptions[0].textContent, '新闻 (0)'))
    assert.equal(main.queryByRole('heading', { name: 'My own material' }), null)
    await user.selectOptions(filter(), essayId)
    assert.ok(main.getByRole('heading', { name: 'My own material' }))
    await user.click(main.getByRole('button', { name: '管理目录', exact: true }))
    await user.clear(q.getByLabelText('目录名称'))
    await user.type(q.getByLabelText('目录名称'), '短文')
    await user.click(q.getByRole('button', { name: '保存目录', exact: true }))
    await until(() => assert.equal(filter().selectedOptions[0].textContent, '短文 (1)'))
    await user.click(main.getByRole('button', { name: '管理目录', exact: true }))
    await user.click(q.getByRole('button', { name: '删除目录', exact: true }))
    await user.click(q.getByRole('button', { name: '确认删除', exact: true }))
    await until(() =>
      assert.ok(!Array.from(filter().options).some((item) => item.value === essayId)),
    )
    assert.equal(filter().value, 'uncategorized')
    assert.ok(main.getByRole('heading', { name: 'My own material' }))
    await user.click(q.getByRole('button', { name: '学习记录', exact: true }))
    await until(() => assert.ok(q.getByLabelText('学习笔记')))
    await user.type(q.getByLabelText('学习笔记'), 'A small step, taken every day.')
    await user.click(q.getByRole('button', { name: '保存记录', exact: true }))
    await until(() => assert.ok(q.getByText('A small step, taken every day.')))
    assert.equal(q.queryByRole('alert'), null)
    assert.deepEqual(ui.errors, [])
  } finally {
    await ui.close()
  }
})
