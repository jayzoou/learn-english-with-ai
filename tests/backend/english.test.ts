import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createEnglishModule } from '../../server/english/module.js'
import { readConfig } from '../../server/config.js'
import { createApp } from '../../server/app.js'
import { createMaterial, normalize, score, validateAnalysis } from '../../server/english/text.js'
import {
  analysisSchema,
  type Analysis,
  type Attempt,
  type Draft,
  type Grade,
  type Lesson,
  type ExerciseAttempts,
  type Material,
  type MaterialFolder,
  type BacktranslationSession,
  type StudyGuide,
  type Suggestion
} from '../../shared/contracts.js'
import { exampleText, mockResponse } from '../../server/english/mock.js'
import type { EnglishAI } from '../../server/english/ai.js'
import type { Task } from '../../server/platform/tasks.js'

const config = readConfig({ NODE_ENV: 'test', AI_MODE: 'mock' })
const json = (body: unknown, key = randomUUID()) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
  body: JSON.stringify(body)
})
function setup(options: Parameters<typeof createEnglishModule>[1] = {}, customConfig = config) {
  return createEnglishModule(customConfig, { databasePath: ':memory:', ...options })
}
async function call<T>(module: ReturnType<typeof setup>, path: string, body?: unknown, method = 'POST'): Promise<T> {
  const response = await module.app.request(
    path,
    body === undefined && method === 'GET' ? undefined : { ...json(body ?? {}), method }
  )
  assert.ok(response.ok, await response.clone().text())
  return (await response.json()) as T
}
async function wait(module: ReturnType<typeof setup>, id: string): Promise<Task> {
  for (let i = 0; i < 300; i++) {
    const task = module.queue.get(id)
    if (!['queued', 'running'].includes(task.status)) return task
    await delay(10)
  }
  throw new Error('Task did not finish')
}
async function material(module: ReturnType<typeof setup>) {
  return (await call<{ material: Material }>(module, '/materials', { title: 'Sleep and learning', text: exampleText }))
    .material
}
async function analyzed(module: ReturnType<typeof setup>, includeStudyGuide = false) {
  const source = await material(module)
  const { task } = await call<{ task: Task }>(module, '/analysis-jobs', {
    materialId: source.id,
    versionId: source.versionId,
    sentenceIds: source.sentences.map((sentence) => sentence.id),
    includeStudyGuide
  })
  const result = await wait(module, task.id)
  assert.equal(result.status, 'succeeded', result.error ?? '')
  return source
}
async function backtranslation(module: ReturnType<typeof setup>) {
  const source = await material(module)
  const path = '/materials/' + source.id + '/backtranslation/' + source.sentences[0]!.id
  const { task } = await call<{ task: Task }>(module, path, {})
  const result = await wait(module, task.id)
  assert.equal(result.status, 'succeeded', result.error ?? '')
  const { session } = await call<{ session: BacktranslationSession }>(module, path, undefined, 'GET')
  return { source, path, session }
}

test('canonical offsets survive Unicode, repeated words and normalization', () => {
  const source = createMaterial({
    title: 'Unicode',
    text: 'We learn 😀.\r\nThe cafe\u0301 that we like is quiet. We learn.',
    source: ''
  })
  assert.equal(source.text, normalize(source.text))
  const ids = new Set<string>()
  for (const sentence of source.sentences) {
    assert.equal(source.text.slice(sentence.start, sentence.end), sentence.text)
    for (const token of sentence.tokens) {
      assert.equal(source.text.slice(token.start, token.end), token.text)
      assert.ok(!ids.has(token.id))
      ids.add(token.id)
    }
  }
  assert.equal(source.text.includes('\r'), false)
  assert.ok(source.text.includes('café'))
})
test('analysis validator rejects missing tokens, invented references and cycles', () => {
  const source = createMaterial({ title: 'Test', text: exampleText, source: '' }),
    sentence = source.sentences[0]!
  const output = analysisSchema.parse(mockResponse('analyze', { sentence }))
  validateAnalysis(output, sentence)
  assert.throws(() => validateAnalysis({ ...output, tokens: output.tokens.slice(1) }, sentence))
  assert.throws(() => validateAnalysis({ ...output, skeletonTokenIds: ['invented'] }, sentence))
  const cyclic = structuredClone(output)
  cyclic.clauses[0]!.parentId = cyclic.clauses[1]!.id
  assert.throws(() => validateAnalysis(cyclic, sentence))
})
test('the standalone service exposes learning routes and its health contract', async (t) => {
  const english = setup()
  t.after(() => english.close())
  const app = createApp(config, english)
  const health = await (await app.request('/health')).json()
  assert.deepEqual(health, { status: 'ok', mode: 'mock', contractVersion: '1' })
  assert.equal((await app.request('/api/english/v1/status')).status, 200)
  assert.equal((await app.request('/api/articles')).status, 404)
  assert.equal((await app.request('/api/chat', json({}))).status, 404)
})
test('production protects learning routes and accepts the configured application token', async (t) => {
  const prod = readConfig({ NODE_ENV: 'production' }),
    disabled = setup({}, prod)
  t.after(() => disabled.close())
  assert.equal((await disabled.app.request('/status')).status, 503)
  const secured = setup(
    {},
    readConfig({ NODE_ENV: 'production', ENGLISH_ACCESS_TOKEN: 'a-secure-application-token-long-enough' })
  )
  t.after(() => secured.close())
  assert.equal((await secured.app.request('/status')).status, 401)
  assert.equal(
    (
      await secured.app.request('/status', {
        headers: { Authorization: 'Bearer a-secure-application-token-long-enough' }
      })
    ).status,
    200
  )
})
test('HTTP middleware preserves CORS, request IDs and payload limits', async (t) => {
  const english = setup()
  t.after(() => english.close())
  const app = createApp(config, english)
  const origin = config.ALLOWED_ORIGINS[0]!
  const preflight = await app.request('/api/english/v1/materials/any-id', {
    method: 'OPTIONS',
    headers: {
      Origin: origin,
      'Access-Control-Request-Method': 'PATCH',
      'Access-Control-Request-Headers': 'Authorization,Idempotency-Key'
    }
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin)
  assert.match(preflight.headers.get('access-control-allow-methods') ?? '', /PATCH/)
  assert.match(preflight.headers.get('access-control-allow-methods') ?? '', /DELETE/)
  assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /Authorization/)
  const denied = await app.request('/api/english/v1/status', { headers: { Origin: 'https://untrusted.example' } })
  assert.equal(denied.status, 403)
  assert.ok(denied.headers.get('X-Request-Id'))
  const oversized = await app.request('/api/english/v1/materials', json({ text: 'a'.repeat(128 * 1024) }))
  assert.equal(oversized.status, 413)
  const missing = await app.request('/missing')
  assert.equal(missing.status, 404)
  assert.equal((await missing.json()).error.requestId, missing.headers.get('X-Request-Id'))
})
test('material creation is durably idempotent and rejects a reused key with other content', async (t) => {
  const module = setup()
  t.after(() => module.close())
  const key = randomUUID(),
    input = { title: 'same', text: exampleText }
  const first = await module.app.request('/materials', json(input, key)),
    second = await module.app.request('/materials', json(input, key))
  assert.equal(first.status, 201)
  assert.deepEqual(await second.json(), await first.json())
  assert.equal((await module.app.request('/materials', json({ ...input, title: 'other' }, key))).status, 409)
  assert.equal(module.db.list('english', 'materials').length, 1)
})
test('material folders classify older records without changing their content version', async (t) => {
  const module = setup()
  t.after(() => module.close())
  const legacy = createMaterial({ title: 'Older material', text: 'Small steps matter.', source: '' })
  module.db.put('english', 'materials', legacy.id, legacy)
  module.db.put('english', 'versions', legacy.versionId, legacy)
  const library = () =>
    call<{ materials: Material[]; folders: MaterialFolder[] }>(module, '/materials', undefined, 'GET')
  assert.equal((await library()).materials[0]?.folderId, null)
  const { folder } = await call<{ folder: MaterialFolder }>(module, '/material-folders', { name: ' News ' })
  assert.equal(folder.name, 'News')
  assert.equal((await module.app.request('/material-folders', json({ name: 'ｎｅｗｓ' }))).status, 409)
  const path = '/materials/' + legacy.id
  const move = (folderId: string | null) =>
    call<{ material: Material }>(module, path, { expectedVersionId: legacy.versionId, folderId }, 'PATCH')
  assert.equal((await move(folder.id)).material.versionId, legacy.versionId)
  assert.equal((await library()).materials[0]?.folderId, folder.id)
  const { material: imported } = await call<{ material: Material }>(module, '/materials', {
    title: 'Imported material',
    text: exampleText,
    folderId: folder.id
  })
  assert.equal(imported.folderId, folder.id)
  assert.equal((await move(null)).material.folderId, null)
  await move(folder.id)
  const folderPath = '/material-folders/' + folder.id
  const renamed = await call<{ folder: MaterialFolder }>(module, folderPath, { name: '短文' }, 'PATCH')
  assert.deepEqual(renamed.folder, { id: folder.id, name: '短文' })
  assert.deepEqual(await call(module, folderPath, {}, 'DELETE'), { movedCount: 2 })
  const remaining = await library()
  assert.equal(remaining.folders.length, 0)
  assert.equal(remaining.materials.length, 2)
  assert.ok(remaining.materials.every((item) => item.folderId === null))
  const detail = await call<{ material: Material }>(module, path, undefined, 'GET')
  assert.equal(detail.material.versionId, legacy.versionId)
  assert.deepEqual(detail.material.sentences, legacy.sentences)
  assert.equal(
    (
      await module.app.request(path, {
        ...json({ expectedVersionId: legacy.versionId, folderId: folder.id }),
        method: 'PATCH'
      })
    ).status,
    404
  )
})
test('material backtranslation gives Chinese guidance, preserves revisions and hides the original until submission', async (t) => {
  const module = setup()
  t.after(() => module.close())
  const { source, path, session } = await backtranslation(module)
  const overview = await call<{ material: { sentences: { id: string; ready: boolean }[] } }>(
    module,
    '/materials/' + source.id + '/backtranslation',
    undefined,
    'GET'
  )
  assert.equal(overview.material.sentences.length, source.sentences.length)
  assert.equal(overview.material.sentences[0]?.ready, true)
  assert.equal(overview.material.sentences[1]?.ready, false)
  assert.ok(session.exercise.prompt.includes('睡眠'))
  assert.ok(session.exercise.guidance.includes('主句'))
  assert.equal(JSON.stringify(session).includes(source.sentences[0]!.text), false)
  assert.equal('semanticUnits' in session.exercise, false)
  assert.equal((await module.app.request('/exercise-sets', json({}))).status, 404)
  const initial = session.attempts[0]!
  assert.equal((await module.app.request('/attempts/' + initial.id + '/reference', json({}))).status, 409)

  const answer = 'The article you shared explain why sleep matters.'
  const { attempt } = await call<{ attempt: Attempt }>(
    module,
    '/attempts/' + initial.id,
    {
      answer,
      expectedRevision: initial.revision
    },
    'PATCH'
  )
  const { task } = await call<{ task: Task }>(module, '/attempts/' + attempt.id + '/submit', {
    expectedRevision: attempt.revision
  })
  assert.equal((await wait(module, task.id)).status, 'succeeded')
  const { source: original } = await call<{ source: string }>(module, '/attempts/' + attempt.id + '/reference', {})
  assert.equal(original, source.sentences[0]!.text)
  const { session: completed } = await call<{ session: BacktranslationSession }>(module, path, undefined, 'GET')
  const grade = completed.grades[0]!
  assert.equal(grade.independent, false)
  assert.equal(grade.issues[0]?.quote, 'explain')
  assert.match(grade.revisedText, /explains/)

  const revisePath = '/exercises/' + session.exercise.id + '/attempts'
  const { attempt: revision } = await call<{ attempt: Attempt }>(module, revisePath, { parentId: attempt.id })
  assert.equal(revision.answer, answer)
  assert.equal((await call<{ attempt: Attempt }>(module, revisePath, { parentId: attempt.id })).attempt.id, revision.id)
  await call(
    module,
    '/attempts/' + revision.id,
    {
      answer: 'The article that you shared explains why sleep matters.',
      expectedRevision: revision.revision
    },
    'PATCH'
  )
  const { task: revisedTask } = await call<{ task: Task }>(module, '/attempts/' + revision.id + '/submit', {
    expectedRevision: revision.revision + 1
  })
  assert.equal((await wait(module, revisedTask.id)).status, 'succeeded')
  const { session: history } = await call<{ session: BacktranslationSession }>(module, path, undefined, 'GET')
  assert.equal(history.attempts[0]?.parentId, attempt.id)
  assert.equal(history.attempts[1]?.answer, answer)
  assert.equal(history.grades.length, 2)
  assert.equal(history.grades.find((item) => item.attemptId === revision.id)?.qualityScore, 100)
})
test('live grading does not anchor on reference; equivalent language can receive full quality credit', async (t) => {
  let captured: Record<string, unknown> = {}
  const ai: EnglishAI = {
    async run(task, schema, _instruction, input) {
      if (task !== 'grade') return schema.parse(mockResponse(task, input))
      captured = input as Record<string, unknown>
      return schema.parse({
        status: 'graded',
        levels: { meaning: 4, grammar: 4, naturalness: 4, mechanics: 4 },
        targetAchievement: null,
        summary: '表达成立。',
        semanticChecks: (captured.semanticUnits as string[]).map((point) => ({
          point,
          status: 'expressed',
          reason: '已表达。'
        })),
        issues: [],
        revisedText: captured.answer,
        reviewReasons: []
      })
    }
  }
  const module = setup({ ai }, readConfig({ NODE_ENV: 'test', AI_MODE: 'live', BAILIAN_API_KEY: 'test-key' }))
  t.after(() => module.close())
  const { session } = await backtranslation(module)
  let attempt = session.attempts[0]!
  const answer = 'The piece you sent me explains the importance of sleep.'
  attempt = (
    await call<{ attempt: Attempt }>(module, '/attempts/' + attempt.id, { answer, expectedRevision: 0 }, 'PATCH')
  ).attempt
  const { task } = await call<{ task: Task }>(module, '/attempts/' + attempt.id + '/submit', { expectedRevision: 1 })
  assert.equal((await wait(module, task.id)).status, 'succeeded')
  const result = await call<{ grades: Grade[] }>(module, '/attempts/' + attempt.id, undefined, 'GET')
  assert.equal('reference' in captured, false)
  assert.equal(captured.answer, answer)
  assert.equal(result.grades[0]?.qualityScore, 100)
  assert.equal(result.grades[0]?.independent, false)
})
test('meaning errors cannot be hidden by otherwise fluent language', () => {
  assert.equal(score({ meaning: 0, grammar: 4, naturalness: 4, mechanics: 4 }), 39)
  assert.equal(score({ meaning: 1, grammar: 4, naturalness: 4, mechanics: 4 }), 59)
  assert.equal(score({ meaning: 2, grammar: 4, naturalness: 4, mechanics: 4 }), 79)
})
test('writing patches apply atomically and never overwrite a changed revision', async (t) => {
  const module = setup()
  t.after(() => module.close())
  let { draft } = await call<{ draft: Draft }>(module, '/drafts', { title: 'Writing', text: 'I is learning English.' })
  let { task } = await call<{ task: Task }>(module, '/revision-suggestions', {
    draftId: draft.id,
    revisionId: draft.revisionId
  })
  const job = await wait(module, task.id)
  assert.equal(job.status, 'succeeded')
  const { suggestion } = await call<{ suggestion: Suggestion }>(
    module,
    '/suggestions/' + (job.result as { suggestionId: string }).suggestionId,
    undefined,
    'GET'
  )
  assert.equal(suggestion.patches[0]?.expected, 'is')
  draft = (
    await call<{ draft: Draft }>(module, '/suggestions/' + suggestion.id + '/apply', {
      patchIds: suggestion.patches.map((patch) => patch.id),
      expectedRevisionId: draft.revisionId
    })
  ).draft
  assert.equal(draft.text, 'I am learning English.')
  const { draft: changed } = await call<{ draft: Draft }>(
    module,
    '/drafts/' + draft.id,
    { text: 'I is writing a new sentence.', expectedRevisionId: draft.revisionId },
    'PATCH'
  )
  draft = changed
  ;({ task } = await call<{ task: Task }>(module, '/revision-suggestions', {
    draftId: draft.id,
    revisionId: draft.revisionId
  }))
  const next = await wait(module, task.id)
  const { suggestion: stale } = await call<{ suggestion: Suggestion }>(
    module,
    '/suggestions/' + (next.result as { suggestionId: string }).suggestionId,
    undefined,
    'GET'
  )
  draft = (
    await call<{ draft: Draft }>(
      module,
      '/drafts/' + draft.id,
      { text: 'My new text must survive.', expectedRevisionId: draft.revisionId },
      'PATCH'
    )
  ).draft
  const response = await module.app.request(
    '/suggestions/' + stale.id + '/apply',
    json({ patchIds: stale.patches.map((patch) => patch.id), expectedRevisionId: draft.revisionId })
  )
  assert.equal(response.status, 409)
  assert.equal(
    (await call<{ draft: Draft }>(module, '/drafts/' + draft.id, undefined, 'GET')).draft.text,
    'My new text must survive.'
  )
})
test('model adapter preserves configured connection settings and records actual usage', async (t) => {
  const liveConfig = readConfig({
    NODE_ENV: 'test',
    AI_MODE: 'live',
    BAILIAN_API_KEY: 'fake-key',
    BAILIAN_MODEL: 'configured-qwen',
    BAILIAN_BASE_URL: 'https://example.test/compatible-mode/v1'
  })
  let seen = false
  const module = setup(
    {
      fetch: async (url, init) => {
        seen = true
        assert.equal(String(url), 'https://example.test/compatible-mode/v1/chat/completions')
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>
        assert.equal(body.model, 'configured-qwen')
        assert.equal(body.enable_thinking, false)
        assert.deepEqual(body.response_format, { type: 'json_object' })
        const messages = body.messages as { role: string; content: string }[]
        const input = JSON.parse(messages.find((message) => message.role === 'user')!.content) as {
          sentence: { text: string; tokens: { id: string; text: string; word: boolean }[] }
        }
        assert.deepEqual(
          input.sentence.tokens.map((token) => token.id),
          input.sentence.tokens.map((_, index) => 't' + index)
        )
        assert.ok(input.sentence.tokens.every((token) => !('start' in token) && !('end' in token)))
        return new Response(
          JSON.stringify({
            id: 'fake-result',
            object: 'chat.completion',
            created: 1,
            model: 'configured-qwen',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: JSON.stringify(mockResponse('analyze', input)) },
                finish_reason: 'stop'
              }
            ],
            usage: { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300 }
          }),
          { headers: { 'Content-Type': 'application/json' } }
        )
      }
    },
    liveConfig
  )
  t.after(() => module.close())
  const source = await analyzed(module)
  const material = await call<{ analyses: Analysis[] }>(module, '/materials/' + source.id, undefined, 'GET')
  const sentence = source.sentences[0]!
  const analysis = material.analyses.find((item) => item.sentenceId === sentence.id)!
  assert.deepEqual(
    analysis.tokens.map((token) => token.tokenId),
    sentence.tokens.map((token) => token.id)
  )
  assert.deepEqual(analysis.clauses.find((clause) => clause.kind === 'relative')?.hostTokenIds, [
    sentence.tokens[1]!.id
  ])
  const modifier = analysis.components.find((item) => item.role === 'modifier')
  assert.deepEqual(modifier?.hostTokenIds, [sentence.tokens[1]!.id])
  assert.match(modifier?.explanation ?? '', /修饰 article/)

  const { task } = await call<{ task: Task }>(module, '/analysis-jobs', {
    materialId: source.id,
    versionId: source.versionId,
    sentenceIds: source.sentences.map((part) => part.id)
  })
  assert.equal((await wait(module, task.id)).status, 'succeeded')
  assert.ok(seen)
  const calls = module.db.connection.prepare("SELECT * FROM platform_ai_calls WHERE status='succeeded'").all()
  assert.equal(calls.length, 3)
  assert.equal(calls[0]?.input_tokens, 100)
})
test('Qwen4 Max requests strict schemas, corrects invalid sentence output once and completes the full guide', async (t) => {
  const liveConfig = readConfig({
    NODE_ENV: 'test',
    AI_MODE: 'live',
    BAILIAN_API_KEY: 'fake-key',
    BAILIAN_MODEL: 'qwen4-max',
    BAILIAN_BASE_URL: 'https://example.test/compatible-mode/v1'
  })
  const attempts = new Map<string, number>()
  const module = setup(
    {
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init?.body))
        assert.equal(body.model, 'qwen4-max')
        assert.equal(body.enable_thinking, false)
        const format = body.response_format
        assert.equal(format.type, 'json_schema')
        assert.equal(format.json_schema.strict, true)
        assert.equal(format.json_schema.schema.type, 'object')
        const isGuide = format.json_schema.name === 'english_studyGuide'
        const isLesson = format.json_schema.name === 'english_lesson'
        const input = JSON.parse(body.messages.find((message: { role: string }) => message.role === 'user').content)
        const prompt = body.messages.find((message: { role: string }) => message.role === 'system').content
        const key = isGuide ? 'guide' : isLesson ? 'lesson' : input.sentence.text
        const count = (attempts.get(key) ?? 0) + 1
        attempts.set(key, count)
        let output = mockResponse(isGuide ? 'studyGuide' : isLesson ? 'lesson' : 'analyze', input)
        if (isGuide) {
          if (count === 1) output = { ...(output as object), studySteps: ['只返回了一步'] }
          else assert.match(prompt, /上次校验失败：.*studySteps/)
        } else if (isLesson) {
          assert.ok(format.json_schema.schema.required.includes('composition'))
        } else {
          assert.ok(format.json_schema.schema.required.includes('tokens'))
          if (key.startsWith('The article')) {
            if (count === 1) output = [{ translation: '字段结构异常' }]
            else assert.match(prompt, /上次校验失败：模型返回的结构/)
          }
          if (key.startsWith('When we learn')) {
            const data = analysisSchema.parse(output)
            if (count === 1) output = { ...data, tokens: data.tokens.slice(1) }
            else assert.match(prompt, /上次校验失败：词法分析缺少/)
          }
        }
        return Response.json({
          id: 'fake-result',
          object: 'chat.completion',
          created: 1,
          model: 'qwen4-max',
          choices: [
            { index: 0, message: { role: 'assistant', content: JSON.stringify(output) }, finish_reason: 'stop' }
          ],
          usage: { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300 }
        })
      }
    },
    liveConfig
  )
  t.after(() => module.close())
  const source = await analyzed(module, true)
  const detail = await call<{ analyses: Analysis[]; studyGuide: StudyGuide | null }>(
    module,
    '/materials/' + source.id,
    undefined,
    'GET'
  )
  assert.equal(detail.analyses.length, 3)
  assert.equal(detail.studyGuide?.materialVersionId, source.versionId)
  assert.deepEqual(
    source.sentences.map((sentence) => attempts.get(sentence.text)),
    [2, 2, 1]
  )
  assert.equal(attempts.get('guide'), 2)
  assert.equal(attempts.get('lesson'), 1)
  const invalidCalls = module.db.connection
    .prepare("SELECT input_tokens, output_tokens FROM platform_ai_calls WHERE status='invalid_response'")
    .all()
  assert.deepEqual(
    invalidCalls.map((row) => [row.input_tokens, row.output_tokens]),
    [
      [100, 200],
      [100, 200]
    ]
  )
})

test('full-material guide retries independently of sentence analysis and is bound to its version', async (t) => {
  let sentenceCalls = 0
  let guideCalls = 0
  const module = setup({
    ai: {
      async run(task, schema, _instruction, input) {
        if (task === 'analyze') sentenceCalls++
        if (task === 'studyGuide' && ++guideCalls === 1) throw new Error('Unavailable')
        return schema.parse(mockResponse(task, input))
      }
    }
  })
  t.after(() => module.close())
  const source = await material(module)
  const fullRequest = {
    materialId: source.id,
    versionId: source.versionId,
    sentenceIds: source.sentences.map((sentence) => sentence.id)
  }
  const request = async (body: typeof fullRequest & { includeStudyGuide?: boolean }) => {
    const { task } = await call<{ task: Task }>(module, '/analysis-jobs', body)
    return wait(module, task.id)
  }
  const detail = () =>
    call<{ analyses: Analysis[]; studyGuide: StudyGuide | null }>(module, '/materials/' + source.id, undefined, 'GET')

  const single = await request({ ...fullRequest, sentenceIds: fullRequest.sentenceIds.slice(0, 1) })
  assert.equal(single.status, 'succeeded')
  assert.equal((await detail()).studyGuide, null)
  assert.equal(guideCalls, 0)

  const partial = await request({ ...fullRequest, includeStudyGuide: true })
  assert.equal(partial.status, 'partial')
  assert.equal((await detail()).analyses.length, source.sentences.length)
  assert.equal((await detail()).studyGuide, null)

  assert.equal((await request({ ...fullRequest, includeStudyGuide: true })).status, 'succeeded')
  const guide = (await detail()).studyGuide
  assert.equal(guide?.materialVersionId, source.versionId)
  assert.equal(guide?.learningPoints[1]?.sentenceNumber, 2)
  assert.equal(guide?.studySteps.length, 3)

  await request({ ...fullRequest, includeStudyGuide: true })
  assert.equal(guideCalls, 2)
  assert.equal(sentenceCalls, source.sentences.length)
  await call(
    module,
    '/materials/' + source.id,
    { expectedVersionId: source.versionId, text: 'A different text.' },
    'PATCH'
  )
  assert.equal((await detail()).studyGuide, null)
})

test('lesson extraction recovers separately and homework links to the article and preserves revisions', async (t) => {
  let lessonCalls = 0
  let sentenceCalls = 0
  const module = setup({
    ai: {
      async run(task, schema, _instruction, input) {
        if (task === 'analyze') sentenceCalls++
        if (task === 'lesson' && ++lessonCalls === 1) throw new Error('Temporary unavailable')
        return schema.parse(mockResponse(task, input))
      }
    }
  })
  t.after(() => module.close())
  const source = await material(module)
  const detail = () =>
    call<{ lesson: Lesson | null; studyGuide: StudyGuide | null }>(module, '/materials/' + source.id, undefined, 'GET')
  const analyze = async () => {
    const { task } = await call<{ task: Task }>(module, '/analysis-jobs', {
      materialId: source.id,
      versionId: source.versionId,
      sentenceIds: source.sentences.map(({ id }) => id),
      includeStudyGuide: true
    })
    return wait(module, task.id)
  }
  assert.equal((await analyze()).status, 'partial')
  assert.ok((await detail()).studyGuide)
  assert.equal((await detail()).lesson, null)
  assert.equal((await analyze()).status, 'succeeded')
  const { lesson } = await detail()
  assert.ok(lesson)
  assert.deepEqual(
    lesson.items.map((item) => item.kind),
    ['phrase', 'pattern']
  )
  assert.ok(lesson.items.every((item) => source.sentences[item.sentenceNumber - 1]!.text.includes(item.quote)))
  assert.deepEqual(
    lesson.homework.map((item) => item.lessonTask),
    ['substitution', 'composition']
  )
  assert.match(lesson.homework[0]!.frame ?? '', /___/)
  assert.equal((await analyze()).status, 'succeeded')
  assert.deepEqual((await detail()).lesson, lesson)
  assert.equal(lessonCalls, 2)
  assert.equal(sentenceCalls, source.sentences.length)

  const taskPath = '/exercises/' + lesson.homework[0]!.id + '/attempts'
  const path = '/materials/' + source.id + '/lesson/' + lesson.homework[0]!.id
  const blank = await call<{ attempt: Attempt }>(module, taskPath, {})
  const original = 'Daily practice can lead to improve your writing.'
  const answerPath = '/attempts/' + blank.attempt.id
  const saved = await call<{ attempt: Attempt }>(module, answerPath, { answer: original, expectedRevision: 0 }, 'PATCH')
  const { task } = await call<{ task: Task }>(module, answerPath + '/submit', {
    expectedRevision: saved.attempt.revision
  })
  assert.equal((await wait(module, task.id)).status, 'succeeded')
  const { attempt: revision } = await call<{ attempt: Attempt }>(module, taskPath, { parentId: blank.attempt.id })
  assert.equal(revision.answer, original)
  assert.equal(revision.submitted, false)
  const history = await call<ExerciseAttempts>(module, path, undefined, 'GET')
  assert.equal(history.attempts[0]?.id, revision.id)
  assert.equal(history.grades[0]?.issues[0]?.quote, 'lead to improve')
  assert.match(history.grades[0]?.revisedText ?? '', /lead to improving/)
})

test('completed materials survive service restart; exports contain data but no credentials', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'english-db-')),
    path = join(folder, 'learning.sqlite')
  try {
    const first = setup({ databasePath: path }),
      source = await analyzed(first, true)
    const { folder: category } = await call<{ folder: MaterialFolder }>(first, '/material-folders', { name: '已精读' })
    await call(
      first,
      '/materials/' + source.id,
      { expectedVersionId: source.versionId, folderId: category.id },
      'PATCH'
    )
    await first.close()
    const second = setup({ databasePath: path })
    try {
      const data = await call<{ material: Material; analyses: Analysis[]; studyGuide: StudyGuide | null }>(
        second,
        '/materials/' + source.id,
        undefined,
        'GET'
      )
      assert.equal(data.analyses.length, 3)
      assert.equal(data.studyGuide?.materialVersionId, source.versionId)
      assert.equal(data.material.folderId, category.id)
      const exported = await call<{ records: { kind: string; id: string }[] }>(second, '/export', undefined, 'GET')
      assert.ok(exported.records.some((item) => item.kind === 'materialFolders' && item.id === category.id))
      assert.equal(JSON.stringify(exported).includes('BAILIAN_API_KEY'), false)
    } finally {
      await second.close()
    }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
test('cancelling a model task aborts upstream and does not publish incomplete analysis', async (t) => {
  let started: () => void = () => {},
    aborted = false
  const ready = new Promise<void>((resolve) => {
    started = resolve
  })
  const ai: EnglishAI = {
    async run(_task, _schema, _instruction, _input, signal) {
      started()
      return new Promise((_resolve, reject) => {
        signal.addEventListener(
          'abort',
          () => {
            aborted = true
            reject(new DOMException('Stopped', 'AbortError'))
          },
          { once: true }
        )
      })
    }
  }
  const module = setup({ ai })
  t.after(() => module.close())
  const source = await material(module)
  const { task } = await call<{ task: Task }>(module, '/analysis-jobs', {
    materialId: source.id,
    versionId: source.versionId,
    sentenceIds: [source.sentences[0]!.id]
  })
  await ready
  await call(module, '/jobs/' + task.id + '/cancel')
  assert.equal((await wait(module, task.id)).status, 'cancelled')
  assert.equal(aborted, true)
  assert.equal(module.db.list('english', 'analyses').length, 0)
})
test('replayed task events omit model payloads and task creation rejects malformed inputs', async (t) => {
  const module = setup()
  t.after(() => module.close())
  const source = await analyzed(module)
  const tasks = module.queue.list()
  const events = await module.app.request('/jobs/' + tasks[0]!.id + '/events')
  const stream = await events.text()
  assert.match(stream, /event: task/)
  assert.match(stream, /succeeded/)
  assert.equal(stream.includes('"payload"'), false)
  assert.equal(stream.includes(source.text), false)
  assert.equal(
    (await module.app.request('/analysis-jobs', json({ materialId: source.id, sentenceIds: [] }))).status,
    400
  )
})
