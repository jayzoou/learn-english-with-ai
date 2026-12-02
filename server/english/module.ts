import { randomUUID, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { z } from 'zod'
import type { Config } from '../config.js'
import { Database } from '../platform/database.js'
import { AppError } from '../platform/errors.js'
import { TaskQueue } from '../platform/tasks.js'
import { createEnglishAI, type EnglishAI } from './ai.js'
import {
  answerRequest,
  backtranslationGuideSchema,
  continuationSchema,
  explanationSchema,
  goalId,
  goals,
  gradeSchema,
  lessonSchema,
  materialFolderIdSchema,
  materialFolderRequest,
  materialRequest,
  publicExercise,
  sentenceAnalysisSchema,
  studyGuideSchema,
  suggestionSchema,
  type Analysis,
  type Attempt,
  type BacktranslationMaterial,
  type BacktranslationSession,
  type Draft,
  type Exercise,
  type ExerciseAttempts,
  type Grade,
  type LearningRecord,
  type Lesson,
  type Material,
  type MaterialFolder,
  type Revision,
  type StudyGuide,
  type Suggestion
} from '../../shared/contracts.js'
import { createMaterial, digest, prepareSentenceAnalysis, score, tokenize } from './text.js'
import { exampleText } from './mock.js'

const namespace = 'english'
const now = () => new Date().toISOString()
const idSchema = z.string().min(1).max(200)
const folderNameKey = (name: string) => name.normalize('NFKC').toLowerCase()
const analysisRequest = z.object({
  materialId: idSchema,
  versionId: idSchema,
  sentenceIds: z.array(idSchema).min(1).max(80),
  includeStudyGuide: z.boolean().default(false),
  force: z.boolean().default(false)
})
const backtranslationRequest = z.object({
  materialId: idSchema,
  versionId: idSchema,
  sentenceId: idSchema
})
const revisionRequest = z.object({ text: z.string().max(20000), expectedRevisionId: idSchema })
const suggestionRequest = z.object({
  draftId: idSchema,
  revisionId: idSchema,
  mode: z.enum(['minimal', 'natural']).default('minimal')
})
type Continuation = { id: string; draftId: string; revisionId: string; candidates: string[]; simulated: boolean }

export interface EnglishModule {
  app: Hono<{ Variables: { requestId: string } }>
  db: Database
  queue: TaskQueue
  close(): Promise<void>
}
export function createEnglishModule(
  config: Config,
  options: { databasePath?: string; ai?: EnglishAI; fetch?: typeof globalThis.fetch } = {}
): EnglishModule {
  const db = new Database(options.databasePath ?? config.ENGLISH_DATABASE)
  const queue = new TaskQueue(db, namespace, 2)
  const ai = options.ai ?? createEnglishAI(config, db, options.fetch)
  const simulated = config.AI_MODE === 'mock'
  const app = new Hono<{ Variables: { requestId: string } }>()
  const get = <T>(kind: string, id: string): T => {
    const value = db.get<T>(namespace, kind, id)
    if (!value) throw new AppError('NOT_FOUND', '内容不存在或已删除。', 404)
    return value
  }
  const put = (kind: string, id: string, value: unknown) => db.put(namespace, kind, id, value)
  const list = <T>(kind: string) => db.list<T>(namespace, kind)
  const headAnalysis = (versionId: string, sentenceId: string) => {
    const head = db.get<{ id: string }>(namespace, 'analysisHeads', versionId + ':' + sentenceId)
    return head ? db.get<Analysis>(namespace, 'analyses', head.id) : undefined
  }
  const studyGuideKey = (versionId: string) => versionId + ':' + config.AI_MODE
  const getStudyGuide = (versionId: string) =>
    db.get<StudyGuide>(namespace, 'studyGuides', studyGuideKey(versionId)) ?? null
  const getLesson = (versionId: string) => db.get<Lesson>(namespace, 'lessons', studyGuideKey(versionId)) ?? null
  const correctModelOutput = async <T>(
    signal: AbortSignal,
    run: (feedback?: string) => Promise<T>,
    onCorrection: () => void
  ) => {
    try {
      return await run()
    } catch (error) {
      signal.throwIfAborted()
      if (
        !(error instanceof AppError) ||
        ![
          'MODEL_INVALID_OUTPUT',
          'INVALID_ANALYSIS',
          'INVALID_STUDY_GUIDE',
          'INVALID_LESSON',
          'INVALID_GRADE'
        ].includes(error.code)
      )
        throw error
      onCorrection()
      return run('上次校验失败：' + error.message + '请核对字段、范围和编号，再返回完整的 JSON 对象。')
    }
  }
  const saveStudyGuide = async (
    source: Material,
    analyses: Analysis[],
    signal: AbortSignal,
    onCorrection: () => void
  ) => {
    if (getStudyGuide(source.versionId)) return
    const analysisBySentence = new Map(analyses.map((item) => [item.sentenceId, item]))
    const input = {
      title: source.title,
      sentences: source.sentences.map((sentence) => {
        const analysis = analysisBySentence.get(sentence.id)
        const goalIds = analysis?.simulated === simulated ? analysis.goalIds : []
        return {
          number: sentence.index + 1,
          text: sentence.text,
          topics: goalIds.map((id) => goals.find((goal) => goal.id === id)?.name ?? id)
        }
      })
    }
    const instruction = [
      '为读者写简短的中文英语学习导学。introduction 用一句话说明材料类型及特点，控制在60字内。',
      'summary 用不超过120字概括全文，忠于原文，不编造出处、作者或事实。',
      'learningPoints 返回1到3项。每项包含 title（20字内）、explanation（80字内，内含不超过8个词的原文例子和简短解释）和 sentenceNumber（整数，等于例子所在句的 number）。',
      'studySteps 返回2到3个字符串，每条不超过60字，写清建议看哪句、改写什么或怎么练习。',
      '句子解析中的语法提示仅供参考，请以句子正文为准。'
    ].join('\n')
    const guide = await correctModelOutput(
      signal,
      async (feedback) => {
        const output = await ai.run(
          'studyGuide',
          studyGuideSchema,
          feedback ? instruction + '\n' + feedback : instruction,
          input,
          signal
        )
        if (output.learningPoints.some((point) => point.sentenceNumber > source.sentences.length))
          throw new AppError(
            'INVALID_STUDY_GUIDE',
            '导学引用的句子超出材料范围，本文共有' + source.sentences.length + '句。',
            502
          )
        return output
      },
      onCorrection
    )
    signal.throwIfAborted()
    ensureMaterial(source.id)
    put('studyGuides', studyGuideKey(source.versionId), {
      ...guide,
      materialVersionId: source.versionId,
      simulated,
      createdAt: now()
    } satisfies StudyGuide)
  }
  const saveLesson = async (source: Material, signal: AbortSignal, onCorrection: () => void) => {
    if (getLesson(source.versionId)) return
    const input = {
      title: source.title,
      sentences: source.sentences.map((sentence) => ({ number: sentence.index + 1, text: sentence.text }))
    }
    const instructions = [
      '从原文提取1到5个可迁移的常用词组（phrase）和实用句型（pattern）。材料允许时两种都给，优先挑真实日常用法。expression 是词组原形或带可替换槽位的句型；meaning 写中文意思，usage 简述适用场景或搭配限制。',
      'quote 必须是对应句子的连续原文片段，保留大小写和标点，sentenceNumber 是输入的句子编号。',
      '布置两项英文作业，itemNumber 是 items 中从1开始的位置。substitution 给一个含 ___ 的英文句框 frame，保留目标句型，中文 prompt 明确要求换入新的具体内容并写完整英文句，不给答案。composition 要求在另一真实情境独立写一句，保留选中的核心表达，中文 prompt 给情境但不给英文答案。',
      '保持简短。只根据材料选择目标，练习场景可另设。'
    ].join('\n')
    const plan = await correctModelOutput(
      signal,
      async (feedback) => {
        const output = await ai.run(
          'lesson',
          lessonSchema,
          feedback ? instructions + '\n' + feedback : instructions,
          input,
          signal
        )
        if (output.items.some((item) => !source.sentences[item.sentenceNumber - 1]?.text.includes(item.quote)))
          throw new AppError('INVALID_LESSON', '学习目标的引文须与对应句子的原文完全一致。', 502)
        if (
          !output.items[output.substitution.itemNumber - 1] ||
          !output.items[output.composition.itemNumber - 1] ||
          !output.substitution.frame.includes('___')
        )
          throw new AppError('INVALID_LESSON', '作业须指向有效的学习目标，替换句框须含 ___。', 502)
        return output
      },
      onCorrection
    )
    signal.throwIfAborted()
    ensureMaterial(source.id)
    db.transaction(() => {
      if (getLesson(source.versionId)) return
      const modes = ['substitution', 'composition'] as const
      const homework = modes.map((lessonTask) => {
        const task = plan[lessonTask]
        const item = plan.items[task.itemNumber - 1]!
        const exercise: Exercise & { lessonTask: typeof lessonTask } = {
          id: digest(['lesson', config.AI_MODE, source.versionId, lessonTask].join(':')),
          setId: '',
          materialId: source.id,
          materialVersionId: source.versionId,
          sentenceId: source.sentences[item.sentenceNumber - 1]!.id,
          lessonTask,
          kind: lessonTask === 'substitution' ? 'rewrite' : 'transfer',
          instruction: lessonTask === 'substitution' ? '句型替换' : '独立造句',
          prompt: task.prompt,
          frame: lessonTask === 'substitution' ? plan.substitution.frame : undefined,
          targetId: 'collocation',
          targetLabel: item.expression,
          reference: '',
          semanticUnits: ['在指定情境中正确使用目标表达'],
          hints: ['', '', ''],
          simulated,
          createdAt: now()
        }
        put('exercises', exercise.id, exercise)
        return { ...publicExercise(exercise), lessonTask, itemNumber: task.itemNumber }
      })
      put('lessons', studyGuideKey(source.versionId), {
        materialVersionId: source.versionId,
        items: plan.items,
        homework,
        simulated
      } satisfies Lesson)
    })
  }
  const ensureMaterial = (id: string) => {
    const material = get<Material>('materials', id)
    return { ...material, folderId: material.folderId ?? null }
  }
  const getFolder = (id: string) => {
    const folder = db.get<MaterialFolder>(namespace, 'materialFolders', id)
    if (!folder) throw new AppError('FOLDER_NOT_FOUND', '目录不存在，请刷新后再试。', 404)
    return folder
  }
  const saveFolder = (name: string, id: string = randomUUID()) => {
    if (
      list<MaterialFolder>('materialFolders').some(
        (folder) => folder.id !== id && folderNameKey(folder.name) === folderNameKey(name)
      )
    ) {
      throw new AppError('FOLDER_NAME_CONFLICT', '已存在同名目录。', 409)
    }
    const folder = { id, name }
    put('materialFolders', id, folder)
    return folder
  }
  const version = (id: string) => {
    const source = get<Material>('versions', id)
    ensureMaterial(source.id)
    return source
  }
  const backtranslationId = (versionId: string, sentenceId: string) =>
    digest(['backtranslation', config.AI_MODE, versionId, sentenceId].join(':'))
  const backtranslationSource = (materialId: string, sentenceId: string) => {
    const material = ensureMaterial(materialId)
    const sentence = material.sentences.find((item) => item.id === sentenceId)
    if (!sentence) throw new AppError('NOT_FOUND', '当前材料中找不到这句话。', 404)
    return { material, sentence, exerciseId: backtranslationId(material.versionId, sentence.id) }
  }
  const newAttempt = (exercise: Exercise, exposures: Attempt[], parent?: Attempt): Attempt => ({
    id: randomUUID(),
    exerciseId: exercise.id,
    answer: parent?.answer ?? '',
    revision: 0,
    submitted: false,
    hintLevel: Math.max(exercise.guidance ? 1 : 0, ...exposures.map((item) => item.hintLevel)),
    referenceViewed: exposures.some((item) => item.referenceViewed),
    feedbackViewed: !!parent || exposures.some((item) => item.submitted),
    parentId: parent?.id ?? null,
    createdAt: now()
  })
  const exerciseAttempts = (exerciseId: string): ExerciseAttempts => {
    const attempts = list<Attempt>('attempts')
      .filter((attempt) => attempt.exerciseId === exerciseId)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    const ids = new Set(attempts.map((attempt) => attempt.id))
    return { attempts, grades: list<Grade>('grades').filter((grade) => ids.has(grade.attemptId)) }
  }
  const publicTask = (id: string) => {
    const { payload: _payload, ...task } = queue.get(id)
    void _payload
    return task
  }
  const saveRevision = (draft: Draft, text: string): Draft => {
    const revision: Revision = {
      id: randomUUID(),
      draftId: draft.id,
      parentId: draft.revisionId,
      text,
      createdAt: now()
    }
    const next = { ...draft, text, revisionId: revision.id, updatedAt: revision.createdAt }
    put('revisions', revision.id, revision)
    put('drafts', draft.id, next)
    return next
  }

  app.use('*', async (c, next) => {
    const token = config.ENGLISH_ACCESS_TOKEN
    if (token) {
      const provided = Buffer.from(c.req.header('Authorization')?.replace(/^Bearer /, '') ?? '')
      const expected = Buffer.from(token)
      if (provided.length !== expected.length || !timingSafeEqual(provided, expected))
        throw new AppError('UNAUTHORIZED', '请在设置中填写学习应用访问令牌。', 401)
    } else if (config.NODE_ENV === 'production') {
      throw new AppError('ENGLISH_NOT_CONFIGURED', '学习服务尚未配置 ENGLISH_ACCESS_TOKEN。', 503)
    } else if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(c.req.url).hostname)) {
      throw new AppError('LOCAL_ONLY', '未配置访问令牌时，学习模块仅允许本机使用。', 403)
    }
    await next()
  })
  app.use('*', async (c, next) => {
    if (['GET', 'OPTIONS'].includes(c.req.method)) return next()
    const key = z.string().min(8).max(128).parse(c.req.header('Idempotency-Key'))
    const fingerprint = digest(c.req.method + c.req.path + (await c.req.raw.clone().text()))
    const existing = db.connection
      .prepare('SELECT fingerprint,response FROM platform_idempotency WHERE namespace=? AND key=?')
      .get(namespace, key)
    if (existing) {
      if (existing.fingerprint !== fingerprint)
        throw new AppError('IDEMPOTENCY_CONFLICT', '提交标识已用于其他内容。', 409)
      const cached = JSON.parse(String(existing.response)) as { status: number; body: unknown } | null
      if (!cached) throw new AppError('REQUEST_IN_PROGRESS', '相同请求正在处理中。', 409)
      return c.json(cached.body as Record<string, unknown>, cached.status as 200)
    }
    db.connection.prepare('INSERT INTO platform_idempotency VALUES(?,?,?,?)').run(namespace, key, fingerprint, 'null')
    try {
      await next()
      if (c.res.status < 400) {
        const response = { status: c.res.status, body: (await c.res.clone().json()) as unknown }
        db.connection
          .prepare('UPDATE platform_idempotency SET response=? WHERE namespace=? AND key=?')
          .run(JSON.stringify(response), namespace, key)
      } else db.connection.prepare('DELETE FROM platform_idempotency WHERE namespace=? AND key=?').run(namespace, key)
    } catch (error) {
      db.connection.prepare('DELETE FROM platform_idempotency WHERE namespace=? AND key=?').run(namespace, key)
      throw error
    }
  })

  queue.register('analyze', async (raw, task) => {
    const input = analysisRequest.parse(raw),
      source = version(input.versionId)
    if (source.id !== input.materialId) throw new AppError('VERSION_CONFLICT', '材料版本不匹配。', 409)
    const selected = input.sentenceIds.map((id) => {
      const sentence = source.sentences.find((part) => part.id === id)
      if (!sentence) throw new AppError('NOT_FOUND', '句子不存在。', 404)
      return sentence
    })
    if (
      input.includeStudyGuide &&
      (selected.length !== source.sentences.length || new Set(input.sentenceIds).size !== selected.length)
    )
      throw new AppError('FULL_ANALYSIS_REQUIRED', '生成导学需要包含全文句子。')
    const createGuide = input.includeStudyGuide && !getStudyGuide(source.versionId)
    const createLesson = input.includeStudyGuide && !getLesson(source.versionId)
    const lessonStep = selected.length + Number(createGuide)
    const totalSteps = lessonStep + Number(createLesson)
    const analyses: Analysis[] = [],
      errors: { sentenceId: string; message: string }[] = []
    for (const [index, sentence] of selected.entries()) {
      task.signal.throwIfAborted()
      task.progress(index, totalSteps, '正在解析第 ' + (index + 1) + ' / ' + selected.length + ' 句')
      const cached = headAnalysis(source.versionId, sentence.id)
      if (cached && !input.force) {
        analyses.push(cached)
        continue
      }
      try {
        const prepared = prepareSentenceAnalysis(sentence)
        const instruction =
          '逐词分析输入 sentence。tokens 必须覆盖每个输入 token（包括标点）。所有引用使用给定的短 id（如 t0、t1），保留顺序。morphology 只填写值得说明的词形，其他留空。clauses 的 main 根节点 parentId 为 null，tokenIds 必须包含全句（含标点），子句 parentId 指向实际包含它的父节点。skeletonTokenIds 保留主干对应原词。区分词性、成分和从句。label 只写简短中文类型，例如“关系从句”或“后置定语”。子句的 explanation 用简短中文说明句中具体作用；关系从句的 hostTokenIds 填被修饰的先行词，内容从句填它补足的词，状语从句尽量指向所补充的谓语。components 的 explanation 用一句中文说明该片段的作用；modifier 和 adverbial 的 hostTokenIds 填它修饰或补充的词，具体对象无法确定或没有时填空数组。hostTokenIds 不要重复该片段的词，也不要用整个上级结构来代替具体对象。goalIds 仅从目录选择，最多3个。'
        const context = {
          previous: source.sentences[sentence.index - 1]?.text,
          next: source.sentences[sentence.index + 1]?.text
        }
        const analysis = await correctModelOutput(
          task.signal,
          async (feedback) => {
            const output = await ai.run(
              'analyze',
              sentenceAnalysisSchema,
              feedback ? instruction + '\n' + feedback : instruction,
              { sentence: prepared.input, context, goals },
              task.signal
            )
            return prepared.resolve(output)
          },
          () => task.progress(index, totalSteps, '正在校正第 ' + (index + 1) + ' 句的分析')
        )
        task.signal.throwIfAborted()
        ensureMaterial(source.id)
        const result: Analysis = {
          ...analysis,
          id: randomUUID(),
          sentenceId: sentence.id,
          materialVersionId: source.versionId,
          simulated,
          createdAt: now()
        }
        db.transaction(() => {
          put('analyses', result.id, result)
          put('analysisHeads', source.versionId + ':' + sentence.id, { id: result.id })
        })
        analyses.push(result)
      } catch (error) {
        task.signal.throwIfAborted()
        errors.push({
          sentenceId: sentence.id,
          message: error instanceof AppError ? error.message : '该句解析未通过校验，请重试。'
        })
      }
    }
    if (!analyses.length) throw new AppError('ANALYSIS_FAILED', errors[0]?.message ?? '解析未完成。', 502)
    const result = { analysisIds: analyses.map((item) => item.id), errors, materialId: source.id }
    if (errors.length) {
      task.progress(selected.length, totalSteps, '已保存解析成功的句子')
      return { result, partial: true }
    }
    if (createGuide) {
      task.progress(selected.length, totalSteps, '正在生成全文导学')
      try {
        await saveStudyGuide(source, analyses, task.signal, () =>
          task.progress(selected.length, totalSteps, '正在校正全文导学')
        )
      } catch (error) {
        task.signal.throwIfAborted()
        const studyGuideError = error instanceof AppError ? error.message : '导学未生成，请重试。'
        return { result: { ...result, studyGuideError }, partial: true }
      }
    }
    if (createLesson) {
      task.progress(lessonStep, totalSteps, '正在提取词组和句型并生成作业')
      try {
        await saveLesson(source, task.signal, () => task.progress(lessonStep, totalSteps, '正在校正本课作业'))
      } catch (error) {
        task.signal.throwIfAborted()
        const lessonError = error instanceof AppError ? error.message : '本课作业暂时未生成。'
        return { result: { ...result, lessonError }, partial: true }
      }
    }
    task.progress(totalSteps, totalSteps, '分析结果已保存')
    return { result }
  })
  // Retire any mixed exercise jobs left in the durable queue by an earlier version.
  queue.register('exercises', async () => {
    throw new AppError('EXERCISE_GENERATION_REMOVED', '关联训练已停用，请在材料中开始回译训练。', 410)
  })
  queue.register('backtranslation', async (raw, task) => {
    const input = backtranslationRequest.parse(raw)
    const { material, sentence, exerciseId } = backtranslationSource(input.materialId, input.sentenceId)
    if (material.versionId !== input.versionId)
      throw new AppError('VERSION_CONFLICT', '材料版本已更新，请重新打开。', 409)
    if (db.get<Exercise>(namespace, 'exercises', exerciseId)) return { result: { exerciseId } }

    task.progress(0, 1, '正在准备回译引导')
    const analysis = headAnalysis(material.versionId, sentence.id)
    const guide = await ai.run(
      'backtranslation',
      backtranslationGuideSchema,
      '为指定英文句子准备中文回译。prompt 只写忠实于目标句的中文译文，不翻译前后文。guidance 用一两句中文提示可以怎样组织主干、时态或搭配，不给完整英文答案。semanticUnits 列出该句必须保留的中文语义要点，去重并保留否定、因果、时间等关键信息。不要引用完整英文原句。',
      {
        sentence: sentence.text,
        context: {
          previous: material.sentences[sentence.index - 1]?.text,
          next: material.sentences[sentence.index + 1]?.text
        },
        translationHint: analysis?.simulated === simulated ? analysis.translation : undefined
      },
      task.signal
    )
    const englishWords = (value: string) =>
      value
        .toLowerCase()
        .match(/[a-z0-9]+/g)
        ?.join(' ') ?? ''
    const original = englishWords(sentence.text)
    const leaksOriginal =
      original &&
      [guide.prompt, guide.guidance].some((part) => (' ' + englishWords(part) + ' ').includes(' ' + original + ' '))
    if (leaksOriginal) throw new AppError('ANSWER_LEAK', '回译引导包含英文原句，请重试。', 502)
    task.signal.throwIfAborted()
    if (ensureMaterial(material.id).versionId !== material.versionId)
      throw new AppError('VERSION_CONFLICT', '材料版本已更新，请重新打开。', 409)

    const exercise: Exercise = {
      ...guide,
      semanticUnits: [...new Set(guide.semanticUnits)],
      id: exerciseId,
      setId: '',
      materialId: material.id,
      materialVersionId: material.versionId,
      sentenceId: sentence.id,
      kind: 'backtranslation',
      instruction: '用英文表达下面这句话',
      targetId: analysis?.goalIds[0] ?? 'collocation',
      targetLabel: '句子回译',
      reference: sentence.text,
      hints: [guide.guidance, guide.guidance, guide.guidance],
      simulated,
      createdAt: now()
    }
    db.transaction(() => {
      if (db.get<Exercise>(namespace, 'exercises', exerciseId)) return
      put('exercises', exerciseId, exercise)
      const attempt = newAttempt(exercise, [])
      put('attempts', attempt.id, attempt)
    })
    task.progress(1, 1, '回译引导已准备好')
    return { result: { exerciseId } }
  })
  queue.register('grade', async (raw, task) => {
    const { attemptId, reconsider } = z
      .object({ attemptId: idSchema, reconsider: z.boolean().default(false) })
      .parse(raw)
    const attempt = get<Attempt>('attempts', attemptId),
      exercise = get<Exercise>('exercises', attempt.exerciseId)
    const existing = list<Grade>('grades').find((item) => item.attemptId === attempt.id)
    if (existing && !reconsider) return { result: { gradeId: existing.id, attemptId } }
    task.progress(0, 1, '正在核对意思、语法与表达')
    const instruction = exercise.lessonTask
      ? '像英语老师一样批注本课作业。核对是否按题目使用目标词组或句型，替换题要保留句框的核心结构并使用新的内容，造句题接受所有符合情境且合理的原创句子和必要的词形变化。按题意与用法、语法、自然度、拼写标点分别给0—4档，targetAchievement 单独给目标表达使用等级。逐项核对 semanticUnits，point 保持原文。指出值得修改之处，区分错误与可选润色，quote 必须是用户答案的精确子串，缺项可留空。给具体改法；revisedText 在保留用户原意的基础上给一版完整修改稿。'
      : exercise.guidance
        ? '批注用户提交的英文回译。按意义、语法、自然度、拼写标点分别给0—4档。以中文题面与语义要点为依据，接受不同的正确译法。逐项评价 semanticUnits，point 保持原文。给最有帮助的逐条批注，quote 必须是提交英文的精确片段，漏译可用空引文，reason 指出问题，suggestion 给具体改法。区分语法错误与可选润色。revisedText 必须是一版完整、忠实且自然的优化译文，不增添原意之外的内容。targetAchievement 返回 null，题意不清时标记 needs_review。'
        : '按四维0—4档评价：意义40%、语法30%、自然度20%、拼写标点10%。你只返回等级，程序计算总分。接受所有意思与语法成立的译法，不要求逐字还原；风格偏好不能算语法错误。意义反转或偏题必须显著降低 meaning。quote 必须是答案的精确子串，遗漏用空字符串。逐项评价 semanticUnits，point 保持原文。空泛或题意不清返回 needs_review；不能编造分数。targetAchievement 只评价明确要求的目标结构，普通回译未指定结构时返回 null。revisedText 是保留用户原意的最小修改稿。'
    const gradeAttempt = async (feedback?: string) => {
      const result = await ai.run(
        'grade',
        gradeSchema,
        feedback ? instruction + '\n' + feedback : instruction,
        {
          instruction: exercise.instruction,
          prompt: exercise.prompt,
          semanticUnits: exercise.semanticUnits,
          target: exercise.kind === 'backtranslation' ? null : exercise.targetLabel,
          answer: attempt.answer,
          ...(exercise.lessonTask ? { task: exercise.lessonTask, frame: exercise.frame } : {}),
          // A deterministic fixture needs a reference. Live grading avoids reference anchoring.
          ...(simulated && !exercise.lessonTask ? { reference: exercise.reference } : {})
        },
        task.signal
      )

      if (result.issues.some((issue) => issue.quote && !attempt.answer.includes(issue.quote)))
        throw new AppError('INVALID_GRADE', '评分引用与答案不一致，请重新评价。', 502)
      if (
        result.semanticChecks.length !== exercise.semanticUnits.length ||
        new Set(result.semanticChecks.map((check) => check.point)).size !== exercise.semanticUnits.length ||
        result.semanticChecks.some((check) => !exercise.semanticUnits.includes(check.point))
      )
        throw new AppError('INVALID_GRADE', '评分遗漏了语义要点，请重新评价。', 502)

      return result
    }
    const output = exercise.lessonTask
      ? await correctModelOutput(task.signal, gradeAttempt, () => task.progress(0, 1, '正在校正作业批注'))
      : await gradeAttempt()
    if (output.status === 'graded' && !output.levels) {
      output.status = 'needs_review'
      output.reviewReasons.push('缺少维度等级。')
    }
    if (
      output.issues.some((issue) => issue.category === 'meaning' && issue.severity === 'critical') &&
      (output.levels?.meaning ?? 0) > 1
    ) {
      output.status = 'needs_review'
      output.reviewReasons.push('关键意义错误与维度等级不一致。')
    }
    const qualityScore = output.status === 'graded' && output.levels ? score(output.levels) : null
    const grade: Grade = {
      ...output,
      id: randomUUID(),
      attemptId,
      qualityScore,
      independent:
        !simulated && !attempt.hintLevel && !attempt.referenceViewed && !attempt.parentId && !attempt.feedbackViewed,
      simulated,
      createdAt: now(),
      rubricVersion: '1'
    }
    task.signal.throwIfAborted()
    get<Attempt>('attempts', attemptId)
    db.transaction(() => {
      put('grades', grade.id, grade)
      if (
        !exercise.guidance &&
        !exercise.lessonTask &&
        !reconsider &&
        grade.status === 'graded' &&
        grade.independent &&
        (grade.qualityScore ?? 0) >= 80 &&
        (grade.levels?.meaning ?? 0) >= 3 &&
        (grade.levels?.grammar ?? 0) >= 3 &&
        (grade.targetAchievement === null || grade.targetAchievement >= 3) &&
        !grade.issues.some((issue) => issue.severity === 'critical')
      ) {
        const recordId = 'goal-' + exercise.targetId
        const previous = db.get<LearningRecord>(namespace, 'records', recordId)
        const count = (previous?.independentSuccesses ?? 0) + 1
        put('records', recordId, {
          id: recordId,
          targetId: exercise.targetId,
          note: exercise.targetLabel,
          source: exercise.materialId,
          createdAt: previous?.createdAt ?? now(),
          dueAt: new Date(Date.now() + ([1, 3, 7, 14][Math.min(count - 1, 3)] ?? 1) * 86400000).toISOString(),
          successes: count,
          independentSuccesses: count
        } satisfies LearningRecord)
      }
    })
    task.progress(1, 1, '评价已保存')
    return { result: { gradeId: grade.id, attemptId } }
  })
  queue.register('revise', async (raw, task) => {
    const input = suggestionRequest.parse(raw),
      draft = get<Draft>('drafts', input.draftId),
      revision = get<Revision>('revisions', input.revisionId)
    if (revision.draftId !== draft.id) throw new AppError('VERSION_CONFLICT', '草稿版本不匹配。', 409)
    if (!revision.text.trim() || revision.text.length > 6000)
      throw new AppError('INPUT_TOO_LARGE', '每次检查请提供 1—6,000 个字符。')
    const tokens = tokenize(revision.text, 'draft')
    task.progress(0, 1, '正在逐项检查表达')
    const output = await ai.run(
      'revise',
      suggestionSchema,
      '按 mode 生成修改建议。minimal 只做必要修正并保留原意；natural 可另给可选润色。fromTokenId 到 toTokenId 是要替换的连续原文范围，必须引用输入 tokenId；replacement 是该范围的新内容。正确文本允许空 patches。不要重写用户观点。每项给中文原因。',
      { text: revision.text, tokens: tokens.map(({ id, text }) => ({ id, text })), mode: input.mode },
      task.signal
    )
    const patches = output.patches
      .map((patch) => {
        const first = tokens.find((token) => token.id === patch.fromTokenId),
          last = tokens.find((token) => token.id === patch.toTokenId)
        if (!first || !last || first.start > last.start)
          throw new AppError('INVALID_PATCH', '修改范围不符合原文。', 502)
        return {
          id: randomUUID(),
          start: first.start,
          end: last.end,
          expected: revision.text.slice(first.start, last.end),
          replacement: patch.replacement,
          reason: patch.reason,
          kind: patch.kind
        }
      })
      .sort((a, b) => a.start - b.start)
    if (patches.some((patch, index) => index > 0 && patch.start < (patches[index - 1]?.end ?? 0)))
      throw new AppError('OVERLAPPING_PATCHES', '建议存在重叠，请重新检查。', 502)
    const suggestion: Suggestion = {
      id: randomUUID(),
      draftId: draft.id,
      revisionId: revision.id,
      summary: output.summary,
      patches,
      applied: false,
      simulated,
      createdAt: now()
    }
    task.signal.throwIfAborted()
    get<Draft>('drafts', draft.id)
    put('suggestions', suggestion.id, suggestion)
    task.progress(1, 1, '修改建议已保存')
    return { result: { suggestionId: suggestion.id } }
  })
  queue.register('continue', async (raw, task) => {
    const input = z.object({ draftId: idSchema, revisionId: idSchema }).parse(raw)
    const draft = get<Draft>('drafts', input.draftId),
      revision = get<Revision>('revisions', input.revisionId)
    if (revision.draftId !== draft.id) throw new AppError('VERSION_CONFLICT', '草稿版本不匹配。', 409)
    const output = await ai.run(
      'continue',
      continuationSchema,
      '给出最多3个自然衔接的英文续写候选，每条仅1—2句。尊重原文观点，不添加事实性断言或虚构用户经历。',
      { text: revision.text },
      task.signal
    )
    const result: Continuation = { ...output, id: randomUUID(), draftId: draft.id, revisionId: revision.id, simulated }
    task.signal.throwIfAborted()
    get<Draft>('drafts', draft.id)
    put('continuations', result.id, result)
    return { result: { continuationId: result.id } }
  })
  queue.register('explain', async (raw, task) => {
    const input = z
      .object({
        materialId: idSchema,
        versionId: idSchema,
        sentenceId: idSchema,
        question: z.string().trim().min(1).max(2000),
        tokenId: idSchema.optional()
      })
      .parse(raw)
    const material = version(input.versionId)
    if (material.id !== input.materialId) throw new AppError('VERSION_CONFLICT', '材料版本不匹配。', 409)
    const sentence = material.sentences.find((item) => item.id === input.sentenceId)
    if (!sentence) throw new AppError('NOT_FOUND', '句子不存在。', 404)
    const result = await ai.run(
      'explain',
      explanationSchema,
      '结合当前句子、选中词和已有解析回答问题。解释要简洁、准确，必要时提供一个新例句。不确定的结构明确说明。',
      {
        sentence,
        analysis: headAnalysis(material.versionId, sentence.id),
        question: input.question,
        selectedToken: sentence.tokens.find((token) => token.id === input.tokenId)
      },
      task.signal
    )
    const id = randomUUID()
    put('explanations', id, {
      id,
      materialId: material.id,
      sentenceId: sentence.id,
      question: input.question,
      ...result,
      createdAt: now(),
      simulated
    })
    return { result: { id, ...result } }
  })

  app.get('/status', (c) =>
    c.json({
      mode: config.AI_MODE,
      model: config.AI_MODE === 'live' ? config.BAILIAN_MODEL : 'offline-demo',
      simulated,
      contractVersion: '1',
      goals,
      example: { title: 'Small steps, meaningful progress', text: exampleText }
    })
  )
  app.get('/materials', (c) =>
    c.json({
      materials: list<Material>('materials').map(({ sentences, text: sourceText, ...material }) => {
        void sourceText
        return {
          ...material,
          folderId: material.folderId ?? null,
          sentenceCount: sentences.length,
          analyzedCount: sentences.filter((sentence) => headAnalysis(material.versionId, sentence.id)).length
        }
      }),
      folders: list<MaterialFolder>('materialFolders').sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')),
      simulated
    })
  )
  app.post('/material-folders', async (c) => {
    const { name } = materialFolderRequest.parse(await c.req.json())
    const folder = db.transaction(() => saveFolder(name))
    return c.json({ folder }, 201)
  })
  app.patch('/material-folders/:id', async (c) => {
    const { name } = materialFolderRequest.parse(await c.req.json())
    const folder = db.transaction(() => saveFolder(name, getFolder(c.req.param('id')).id))
    return c.json({ folder })
  })
  app.delete('/material-folders/:id', (c) => {
    const movedCount = db.transaction(() => {
      const { id } = getFolder(c.req.param('id'))
      const materials = list<Material>('materials').filter((material) => material.folderId === id)
      for (const material of materials) {
        put('materials', material.id, { ...material, folderId: null, updatedAt: now() })
      }
      db.remove(namespace, 'materialFolders', id)
      return materials.length
    })
    return c.json({ movedCount })
  })
  app.post('/materials', async (c) => {
    const input = materialRequest.parse(await c.req.json())
    const source = createMaterial(input)
    const material = { ...source, folderId: input.folderId ?? null }
    db.transaction(() => {
      if (material.folderId) getFolder(material.folderId)
      put('materials', material.id, material)
      put('versions', source.versionId, source)
    })
    return c.json({ material }, 201)
  })
  app.get('/materials/:id', (c) => {
    const material = ensureMaterial(c.req.param('id'))
    return c.json({
      material,
      studyGuide: getStudyGuide(material.versionId),
      lesson: getLesson(material.versionId),
      analyses: material.sentences.flatMap((sentence) => {
        const analysis = headAnalysis(material.versionId, sentence.id)
        return analysis ? [analysis] : []
      })
    })
  })
  app.patch('/materials/:id', async (c) => {
    const input = z
      .object({
        expectedVersionId: idSchema,
        title: z.string().trim().min(1).max(150).optional(),
        text: z.string().trim().min(1).max(12000).optional(),
        archived: z.boolean().optional(),
        folderId: materialFolderIdSchema
      })
      .parse(await c.req.json())
    const material = db.transaction(() => {
      const old = ensureMaterial(c.req.param('id'))
      if (input.expectedVersionId !== old.versionId) throw new AppError('VERSION_CONFLICT', '材料已更新，请刷新。', 409)
      if (input.folderId) getFolder(input.folderId)
      const title = input.title ?? old.title
      const source =
        input.text === undefined
          ? old
          : { ...createMaterial({ title, text: input.text, source: old.source }), id: old.id, createdAt: old.createdAt }
      const next = {
        ...source,
        title,
        archived: input.archived ?? old.archived,
        folderId: input.folderId === undefined ? old.folderId : input.folderId,
        updatedAt: now()
      }
      put('materials', next.id, next)
      if (input.text !== undefined) put('versions', source.versionId, source)
      return next
    })
    return c.json({ material })
  })
  app.post('/analysis-jobs', async (c) =>
    c.json({ task: publicTask(queue.create('analyze', analysisRequest.parse(await c.req.json())).id) }, 202)
  )
  app.get('/materials/:id/lesson/:exerciseId', (c) => {
    const material = ensureMaterial(c.req.param('id'))
    const exerciseId = c.req.param('exerciseId')
    if (!getLesson(material.versionId)?.homework.some((exercise) => exercise.id === exerciseId))
      throw new AppError('NOT_FOUND', '当前课程中找不到这项作业。', 404)
    return c.json(exerciseAttempts(exerciseId))
  })
  app.get('/materials/:id/backtranslation', (c) => {
    const material = ensureMaterial(c.req.param('id'))
    const reviewed = new Set(list<Grade>('grades').map((grade) => grade.attemptId))
    const reviewedExercises = new Set(
      list<Attempt>('attempts')
        .filter((attempt) => reviewed.has(attempt.id))
        .map((attempt) => attempt.exerciseId)
    )
    const result: BacktranslationMaterial = {
      id: material.id,
      title: material.title,
      sentences: material.sentences.map((sentence) => {
        const exerciseId = backtranslationId(material.versionId, sentence.id)
        return {
          id: sentence.id,
          index: sentence.index,
          ready: !!db.get<Exercise>(namespace, 'exercises', exerciseId),
          reviewed: reviewedExercises.has(exerciseId)
        }
      })
    }
    return c.json({ material: result })
  })
  app.get('/materials/:id/backtranslation/:sentenceId', (c) => {
    const { exerciseId } = backtranslationSource(c.req.param('id'), c.req.param('sentenceId'))
    const exercise = db.get<Exercise>(namespace, 'exercises', exerciseId)
    if (!exercise?.guidance) return c.json({ session: null })
    const session: BacktranslationSession = {
      exercise: { ...publicExercise(exercise), guidance: exercise.guidance },
      ...exerciseAttempts(exerciseId)
    }
    return c.json({ session })
  })
  app.post('/materials/:id/backtranslation/:sentenceId', (c) => {
    const { material, sentence } = backtranslationSource(c.req.param('id'), c.req.param('sentenceId'))
    const task = queue.create('backtranslation', {
      materialId: material.id,
      versionId: material.versionId,
      sentenceId: sentence.id
    })
    return c.json({ task: publicTask(task.id) }, 202)
  })
  app.get('/exercise-sets', (c) =>
    c.json({
      sets: list<{ id: string; title: string; materialId: string; exerciseIds: string[]; createdAt: string }>('sets')
    })
  )
  app.get('/exercise-sets/:id', (c) => {
    const set = get<{ id: string; title: string; exerciseIds: string[] }>('sets', c.req.param('id'))
    const exercises = set.exerciseIds.map((id) => publicExercise(get<Exercise>('exercises', id)))
    const exerciseIds = new Set(set.exerciseIds)
    return c.json({
      set,
      exercises,
      attempts: list<Attempt>('attempts').filter((attempt) => exerciseIds.has(attempt.exerciseId)),
      grades: list<Grade>('grades').filter((grade) =>
        list<Attempt>('attempts').some(
          (attempt) => attempt.id === grade.attemptId && exerciseIds.has(attempt.exerciseId)
        )
      )
    })
  })
  app.post('/exercises/:id/attempts', async (c) => {
    const exercise = get<Exercise>('exercises', c.req.param('id'))
    const { parentId } = z.object({ parentId: idSchema.optional() }).parse(await c.req.json())
    const parent = parentId ? get<Attempt>('attempts', parentId) : undefined
    if (parent && parent.exerciseId !== exercise.id) throw new AppError('VERSION_CONFLICT', '作答来源不匹配。', 409)
    const exposures = list<Attempt>('attempts').filter((item) => item.exerciseId === exercise.id)
    if (exercise.guidance || exercise.lessonTask) {
      if (parent && !parent.submitted) throw new AppError('NOT_SUBMITTED', '请先提交当前作答。', 409)
      const draft = exposures.find((item) => !item.submitted && item.parentId === (parent?.id ?? null))
      if (draft) return c.json({ attempt: draft })
    }
    const attempt = newAttempt(exercise, exposures, parent)
    put('attempts', attempt.id, attempt)
    return c.json({ attempt }, 201)
  })
  app.patch('/attempts/:id', async (c) => {
    const input = answerRequest.parse(await c.req.json()),
      attempt = get<Attempt>('attempts', c.req.param('id'))
    if (attempt.submitted || attempt.revision !== input.expectedRevision)
      throw new AppError('VERSION_CONFLICT', '作答已提交或在其他页面更新，请刷新。', 409)
    const next = { ...attempt, answer: input.answer, revision: attempt.revision + 1 }
    put('attempts', next.id, next)
    return c.json({ attempt: next })
  })
  app.get('/attempts/:id', (c) => {
    const attempt = get<Attempt>('attempts', c.req.param('id'))
    return c.json({ attempt, grades: list<Grade>('grades').filter((item) => item.attemptId === attempt.id) })
  })
  app.post('/attempts/:id/submit', async (c) => {
    const input = z.object({ expectedRevision: z.number().int() }).parse(await c.req.json())
    const attempt = get<Attempt>('attempts', c.req.param('id'))
    if (attempt.submitted || attempt.revision !== input.expectedRevision)
      throw new AppError('VERSION_CONFLICT', '作答版本已更新。', 409)
    if (!attempt.answer.trim()) throw new AppError('EMPTY_ANSWER', '请先写下你的英文答案。')
    const task = db.transaction(() => {
      put('attempts', attempt.id, { ...attempt, submitted: true })
      return queue.create('grade', { attemptId: attempt.id })
    })
    return c.json({ task: publicTask(task.id) }, 202)
  })
  app.post('/attempts/:id/hint', (c) => {
    const attempt = get<Attempt>('attempts', c.req.param('id')),
      exercise = get<Exercise>('exercises', attempt.exerciseId)
    if (attempt.submitted) throw new AppError('ATTEMPT_SUBMITTED', '已提交的作答不能再使用提示，请创建修改版本。', 409)
    const hintLevel = Math.min(3, attempt.hintLevel + 1),
      next = { ...attempt, hintLevel }
    put('attempts', next.id, next)
    return c.json({ attempt: next, hint: exercise.hints[hintLevel - 1] })
  })
  app.post('/attempts/:id/reference', (c) => {
    const attempt = get<Attempt>('attempts', c.req.param('id')),
      exercise = get<Exercise>('exercises', attempt.exerciseId)
    if (exercise.guidance && !attempt.submitted) throw new AppError('NOT_SUBMITTED', '提交回译后可以对照原句。', 409)
    const next = { ...attempt, referenceViewed: true }
    put('attempts', next.id, next)
    return c.json({
      attempt: next,
      reference: exercise.reference,
      source: version(exercise.materialVersionId).sentences.find((sentence) => sentence.id === exercise.sentenceId)
        ?.text
    })
  })
  app.post('/attempts/:id/reconsider', (c) => {
    const attempt = get<Attempt>('attempts', c.req.param('id'))
    if (!attempt.submitted) throw new AppError('NOT_SUBMITTED', '请先提交答案。')
    return c.json({ task: publicTask(queue.create('grade', { attemptId: attempt.id, reconsider: true }).id) }, 202)
  })
  app.post('/explanations', async (c) =>
    c.json({ task: publicTask(queue.create('explain', await c.req.json()).id) }, 202)
  )
  app.get('/explanations', (c) =>
    c.json({
      explanations: list<{ materialId: string }>('explanations').filter(
        (item) => item.materialId === c.req.query('materialId')
      )
    })
  )
  app.get('/drafts', (c) => c.json({ drafts: list<Draft>('drafts') }))
  app.post('/drafts', async (c) => {
    const input = z
      .object({ title: z.string().trim().min(1).max(150), text: z.string().max(20000).default('') })
      .parse(await c.req.json())
    const id = randomUUID(),
      revisionId = randomUUID(),
      createdAt = now()
    const draft: Draft = { id, title: input.title, text: input.text, revisionId, updatedAt: createdAt }
    db.transaction(() => {
      put('drafts', id, draft)
      put('revisions', revisionId, {
        id: revisionId,
        draftId: id,
        parentId: null,
        text: input.text,
        createdAt
      } satisfies Revision)
    })
    return c.json({ draft }, 201)
  })
  app.get('/drafts/:id', (c) => {
    const draft = get<Draft>('drafts', c.req.param('id'))
    return c.json({
      draft,
      revisions: list<Revision>('revisions').filter((item) => item.draftId === draft.id),
      suggestions: list<Suggestion>('suggestions').filter((item) => item.draftId === draft.id),
      continuations: list<Continuation>('continuations').filter((item) => item.draftId === draft.id)
    })
  })
  app.patch('/drafts/:id', async (c) => {
    const input = revisionRequest.parse(await c.req.json()),
      draft = get<Draft>('drafts', c.req.param('id'))
    if (input.expectedRevisionId !== draft.revisionId)
      throw new AppError('VERSION_CONFLICT', '草稿已更新，本地文字已保留，请重新载入后合并。', 409)
    const next = input.text === draft.text ? draft : db.transaction(() => saveRevision(draft, input.text))
    return c.json({ draft: next })
  })
  app.post('/revision-suggestions', async (c) =>
    c.json({ task: publicTask(queue.create('revise', suggestionRequest.parse(await c.req.json())).id) }, 202)
  )
  app.get('/suggestions/:id', (c) => c.json({ suggestion: get<Suggestion>('suggestions', c.req.param('id')) }))
  app.post('/suggestions/:id/apply', async (c) => {
    const input = z
      .object({ patchIds: z.array(idSchema).min(1).max(20), expectedRevisionId: idSchema })
      .parse(await c.req.json())
    const suggestion = get<Suggestion>('suggestions', c.req.param('id'))
    const draft = db.transaction(() => {
      const current = get<Draft>('drafts', suggestion.draftId)
      if (
        suggestion.applied ||
        current.revisionId !== suggestion.revisionId ||
        current.revisionId !== input.expectedRevisionId
      )
        throw new AppError('VERSION_CONFLICT', '原文已改变，请重新检查后应用建议。', 409)
      if (new Set(input.patchIds).size !== input.patchIds.length)
        throw new AppError('INVALID_PATCH', '不能重复应用修改。')
      const patches = input.patchIds
        .map((id) => {
          const patch = suggestion.patches.find((item) => item.id === id)
          if (!patch) throw new AppError('INVALID_PATCH', '修改项不存在。')
          return patch
        })
        .sort((a, b) => b.start - a.start)
      let text = current.text
      for (const patch of patches) {
        if (text.slice(patch.start, patch.end) !== patch.expected)
          throw new AppError('VERSION_CONFLICT', '原文与修改建议不匹配。', 409)
        text = text.slice(0, patch.start) + patch.replacement + text.slice(patch.end)
      }
      if (text.length > 20000) throw new AppError('INPUT_TOO_LARGE', '修改后草稿超过长度限制。')
      put('suggestions', suggestion.id, { ...suggestion, applied: true })
      return saveRevision(current, text)
    })
    return c.json({ draft })
  })
  app.post('/continuation-suggestions', async (c) => {
    const input = z.object({ draftId: idSchema, revisionId: idSchema }).parse(await c.req.json())
    return c.json({ task: publicTask(queue.create('continue', input).id) }, 202)
  })
  app.get('/continuations/:id', (c) => c.json({ continuation: get<Continuation>('continuations', c.req.param('id')) }))
  app.post('/continuations/:id/apply', async (c) => {
    const input = z
      .object({ index: z.number().int().min(0).max(2), expectedRevisionId: idSchema })
      .parse(await c.req.json())
    const suggestion = get<Continuation>('continuations', c.req.param('id'))
    const draft = db.transaction(() => {
      const current = get<Draft>('drafts', suggestion.draftId)
      if (current.revisionId !== input.expectedRevisionId || current.revisionId !== suggestion.revisionId)
        throw new AppError('VERSION_CONFLICT', '草稿已更新，请重新获取续写。', 409)
      const candidate = suggestion.candidates[input.index]
      if (!candidate) throw new AppError('NOT_FOUND', '续写候选不存在。', 404)
      const text = current.text + (current.text && !/\s$/.test(current.text) ? ' ' : '') + candidate
      if (text.length > 20000) throw new AppError('INPUT_TOO_LARGE', '草稿超过长度限制。')
      return saveRevision(current, text)
    })
    return c.json({ draft })
  })
  app.post('/drafts/:id/restore', async (c) => {
    const input = z.object({ revisionId: idSchema, expectedRevisionId: idSchema }).parse(await c.req.json())
    const draft = get<Draft>('drafts', c.req.param('id')),
      old = get<Revision>('revisions', input.revisionId)
    if (old.draftId !== draft.id || draft.revisionId !== input.expectedRevisionId)
      throw new AppError('VERSION_CONFLICT', '草稿版本不匹配。', 409)
    return c.json({ draft: db.transaction(() => saveRevision(draft, old.text)) })
  })
  app.get('/records', (c) => c.json({ records: list<LearningRecord>('records') }))
  app.post('/records', async (c) => {
    const input = z
      .object({ targetId: goalId, note: z.string().trim().min(1).max(1000), source: z.string().max(1000).default('') })
      .parse(await c.req.json())
    const record: LearningRecord = {
      ...input,
      id: randomUUID(),
      createdAt: now(),
      dueAt: new Date(Date.now() + 86400000).toISOString(),
      successes: 0,
      independentSuccesses: 0
    }
    put('records', record.id, record)
    return c.json({ record }, 201)
  })
  app.get('/reviews/due', (c) =>
    c.json({ records: list<LearningRecord>('records').filter((record) => record.dueAt <= now()) })
  )
  app.get('/jobs', (c) => c.json({ tasks: queue.list().map((task) => publicTask(task.id)) }))
  app.get('/jobs/:id', (c) => c.json({ task: publicTask(c.req.param('id')) }))
  app.post('/jobs/:id/cancel', (c) => {
    queue.cancel(c.req.param('id'))
    return c.json({ task: publicTask(c.req.param('id')) })
  })
  app.post('/jobs/:id/retry', (c) => c.json({ task: publicTask(queue.retry(c.req.param('id')).id) }, 202))
  app.get('/jobs/:id/events', (c) => {
    const id = c.req.param('id')
    queue.get(id)
    const cursor = Number(c.req.header('Last-Event-ID') ?? c.req.query('after') ?? 0)
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw new AppError('INVALID_CURSOR', '事件游标无效。')
    return streamSSE(c, async (stream) => {
      let after = cursor
      while (!stream.aborted) {
        for (const event of queue.events(id, after)) {
          await stream.writeSSE({ id: String(event.id), event: 'task', data: JSON.stringify(event.data) })
          after = event.id
        }
        if (!['queued', 'running'].includes(queue.get(id).status)) break
        await stream.sleep(500)
      }
    })
  })
  app.get('/usage', (c) => {
    const month = new Date().toISOString().slice(0, 7)
    const rows = db.connection
      .prepare(
        'SELECT status,COUNT(*) AS calls,SUM(input_tokens) AS inputTokens,SUM(output_tokens) AS outputTokens,SUM(cost) AS cost FROM platform_ai_calls WHERE namespace=? AND created_at LIKE ? GROUP BY status'
      )
      .all(namespace, month + '%')
    return c.json({ month, budget: config.ENGLISH_MONTHLY_BUDGET_CNY, currency: 'CNY', breakdown: rows, simulated })
  })
  app.get('/export', (c) => c.json({ exportVersion: 1, createdAt: now(), records: db.export(namespace) }))
  app.onError((error, c) => {
    if (error instanceof z.ZodError)
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: '输入内容不符合要求，请检查长度和字段。',
            requestId: c.get('requestId')
          }
        },
        400
      )
    if (error instanceof AppError)
      return c.json(
        { error: { code: error.code, message: error.message, requestId: c.get('requestId') } },
        error.status as 400
      )
    if (error instanceof SyntaxError)
      return c.json({ error: { code: 'INVALID_JSON', message: '请求不是有效 JSON。' } }, 400)
    console.error('English module failed', c.get('requestId'), error instanceof Error ? error.name : 'UnknownError')
    return c.json({ error: { code: 'INTERNAL_ERROR', message: '学习模块暂时不可用，已保存内容保留。' } }, 500)
  })
  return {
    app,
    db,
    queue,
    async close() {
      await queue.close()
      db.close()
    }
  }
}
