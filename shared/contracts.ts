import { z } from 'zod'

export const goals = [
  { id: 'relative', name: '关系从句', description: '用从句补充说明一个人或事物。' },
  { id: 'content', name: '宾语与内容从句', description: '把一个完整意思嵌入句子。' },
  { id: 'tense', name: '时态与时间关系', description: '准确表达动作发生的时间和状态。' },
  { id: 'agreement', name: '主谓一致', description: '让谓语形式与主语保持一致。' },
  { id: 'nonfinite', name: '非谓语结构', description: '理解不定式、分词和动名词。' },
  { id: 'collocation', name: '词语搭配', description: '把词放在自然的组合中使用。' },
  { id: 'condition', name: '条件与因果', description: '清楚表达条件、原因和结果。' },
  { id: 'articles', name: '冠词与名词', description: '注意特指、泛指和可数性。' }
] as const
export const goalId = z.enum(goals.map((goal) => goal.id))
export const posSchema = z.enum([
  'NOUN',
  'PROPN',
  'VERB',
  'AUX',
  'ADJ',
  'ADV',
  'PRON',
  'DET',
  'ADP',
  'CCONJ',
  'SCONJ',
  'PART',
  'NUM',
  'INTJ',
  'PUNCT',
  'X'
])
const ids = z.array(z.string().min(1)).max(250)
const text = z.string().max(3000)
const componentSchema = z.object({
  role: z.enum(['subject', 'verb_group', 'object', 'complement', 'adverbial', 'modifier']),
  tokenIds: ids,
  label: z.string().max(100)
})
const componentExplanation = z.string().max(250)
export const analysisSchema = z.object({
  translation: text,
  explanation: text,
  tokens: z
    .array(
      z.object({
        tokenId: z.string(),
        lemma: z.string().max(100),
        pos: posSchema,
        meaning: z.string().max(200),
        morphology: z.string().max(200)
      })
    )
    .max(250),
  clauses: z
    .array(
      z.object({
        id: z.string().min(1),
        parentId: z.string().nullable(),
        kind: z.enum(['main', 'relative', 'content', 'adverbial', 'nonfinite', 'coordinate']),
        tokenIds: ids,
        hostTokenIds: ids,
        label: z.string().max(100),
        explanation: text
      })
    )
    .max(30),
  components: z
    .array(
      componentSchema.extend({
        hostTokenIds: ids.optional(),
        explanation: componentExplanation.optional()
      })
    )
    .max(40),
  skeletonTokenIds: ids,
  expressions: z.array(z.object({ tokenIds: ids, meaning: text })).max(15),
  goalIds: z.array(goalId).max(3),
  ambiguities: z.array(z.string().max(300)).max(10)
})
// The model supplies every key in strict mode. Older saved analyses can omit the new fields.
export const sentenceAnalysisSchema = analysisSchema.extend({
  components: z
    .array(
      componentSchema.extend({
        hostTokenIds: ids,
        explanation: componentExplanation
      })
    )
    .max(40)
})
export type Analysis = z.infer<typeof analysisSchema> & {
  id: string
  sentenceId: string
  materialVersionId: string
  simulated: boolean
  createdAt: string
}
export const studyGuideSchema = z.object({
  introduction: z.string().trim().min(1).max(100),
  summary: z.string().trim().min(1).max(200),
  learningPoints: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(36),
        explanation: z.string().trim().min(1).max(140),
        sentenceNumber: z.number().int().min(1).max(80)
      })
    )
    .min(1)
    .max(3),
  studySteps: z.array(z.string().trim().min(1).max(110)).min(2).max(3)
})
export type StudyGuide = z.infer<typeof studyGuideSchema> & {
  materialVersionId: string
  simulated: boolean
  createdAt: string
}
const lessonItemSchema = z.object({
  kind: z.enum(['phrase', 'pattern']),
  expression: z.string().trim().min(1).max(100),
  meaning: z.string().trim().min(1).max(140),
  usage: z.string().trim().min(1).max(200),
  quote: z.string().trim().min(1).max(360),
  sentenceNumber: z.number().int().min(1).max(80)
})
const lessonTaskSchema = z.object({
  itemNumber: z.number().int().min(1).max(5),
  prompt: z.string().trim().min(1).max(240)
})
export const lessonSchema = z.object({
  items: z.array(lessonItemSchema).min(1).max(5),
  substitution: lessonTaskSchema.extend({ frame: z.string().trim().min(1).max(180) }),
  composition: lessonTaskSchema
})
export type LessonItem = z.infer<typeof lessonItemSchema>
export interface Lesson {
  materialVersionId: string
  items: LessonItem[]
  homework: (PublicExercise & { lessonTask: 'substitution' | 'composition'; itemNumber: number })[]
  simulated: boolean
}
export interface ExerciseAttempts {
  attempts: Attempt[]
  grades: Grade[]
}
export interface Token {
  id: string
  start: number
  end: number
  text: string
  word: boolean
}
export interface Sentence {
  id: string
  index: number
  start: number
  end: number
  text: string
  tokens: Token[]
}
export interface Material {
  id: string
  versionId: string
  title: string
  text: string
  source: string
  sentences: Sentence[]
  createdAt: string
  updatedAt: string
  archived: boolean
  folderId?: string | null
}
export interface MaterialFolder {
  id: string
  name: string
}
export const exerciseSchema = z.object({
  kind: z.enum(['backtranslation', 'rewrite', 'gap', 'transfer']),
  instruction: text,
  prompt: text,
  targetId: goalId,
  targetLabel: z.string().max(100),
  reference: text,
  semanticUnits: z.array(z.string().max(300)).min(1).max(12),
  hints: z.array(z.string().max(600)).length(3)
})
export type Exercise = z.infer<typeof exerciseSchema> & {
  id: string
  setId: string
  materialId: string
  materialVersionId: string
  sentenceId: string
  createdAt: string
  simulated: boolean
  guidance?: string
  lessonTask?: 'substitution' | 'composition'
  frame?: string
}
export type PublicExercise = Omit<Exercise, 'reference' | 'semanticUnits' | 'hints'>
export const backtranslationGuideSchema = z.object({
  prompt: z.string().trim().min(1).max(1500),
  guidance: z.string().trim().min(1).max(220),
  semanticUnits: z.array(z.string().trim().min(1).max(300)).min(1).max(12)
})
export interface BacktranslationMaterial {
  id: string
  title: string
  sentences: { id: string; index: number; ready: boolean; reviewed: boolean }[]
}
export interface BacktranslationSession extends ExerciseAttempts {
  exercise: PublicExercise & { guidance: string }
}
const level = z.number().int().min(0).max(4)
export const gradeSchema = z.object({
  status: z.enum(['graded', 'needs_review', 'ungradable']),
  levels: z.object({ meaning: level, grammar: level, naturalness: level, mechanics: level }).nullable(),
  targetAchievement: level.nullable(),
  summary: text,
  semanticChecks: z
    .array(
      z.object({
        point: z.string().max(300),
        status: z.enum(['expressed', 'missing', 'changed', 'unclear']),
        reason: z.string().max(500)
      })
    )
    .max(12),
  issues: z
    .array(
      z.object({
        quote: z.string().max(500),
        category: z.enum(['meaning', 'grammar', 'collocation', 'spelling', 'punctuation', 'style']),
        severity: z.enum(['critical', 'major', 'minor', 'suggestion']),
        reason: z.string().max(600),
        suggestion: z.string().max(600)
      })
    )
    .max(15),
  revisedText: text,
  reviewReasons: z.array(z.string().max(300)).max(10)
})
export type Grade = z.infer<typeof gradeSchema> & {
  id: string
  attemptId: string
  qualityScore: number | null
  independent: boolean
  simulated: boolean
  createdAt: string
  rubricVersion: string
}
export interface Attempt {
  id: string
  exerciseId: string
  answer: string
  revision: number
  submitted: boolean
  hintLevel: number
  referenceViewed: boolean
  feedbackViewed: boolean
  parentId: string | null
  createdAt: string
}
export const suggestionSchema = z.object({
  summary: text,
  patches: z
    .array(
      z.object({
        fromTokenId: z.string(),
        toTokenId: z.string(),
        replacement: z.string().max(3000),
        reason: z.string().max(600),
        kind: z.enum(['correction', 'style'])
      })
    )
    .max(20)
})
export interface Draft {
  id: string
  title: string
  revisionId: string
  text: string
  updatedAt: string
}
export interface Revision {
  id: string
  draftId: string
  parentId: string | null
  text: string
  createdAt: string
}
export interface Patch {
  id: string
  start: number
  end: number
  expected: string
  replacement: string
  reason: string
  kind: 'correction' | 'style'
}
export interface Suggestion {
  id: string
  draftId: string
  revisionId: string
  summary: string
  patches: Patch[]
  applied: boolean
  simulated: boolean
  createdAt: string
}
export interface LearningRecord {
  id: string
  targetId: string
  note: string
  source: string
  createdAt: string
  dueAt: string
  successes: number
  independentSuccesses: number
}
export const continuationSchema = z.object({ candidates: z.array(z.string().min(1).max(1000)).min(1).max(3) })
export const explanationSchema = z.object({ explanation: z.string().min(1).max(5000) })
export const materialFolderRequest = z.object({ name: z.string().trim().min(1).max(50) })
export const materialFolderIdSchema = z.string().min(1).max(200).nullable().optional()
export const materialRequest = z.object({
  title: z.string().trim().min(1).max(150),
  text: z.string().trim().min(1).max(12000),
  source: z.string().max(1000).default(''),
  folderId: materialFolderIdSchema
})
export const answerRequest = z.object({
  answer: z.string().max(3000),
  expectedRevision: z.number().int().nonnegative()
})
export function publicExercise(exercise: Exercise): PublicExercise {
  const { reference: _reference, semanticUnits: _semanticUnits, hints: _hints, ...result } = exercise
  void _reference
  void _semanticUnits
  void _hints
  return result
}
