import { createHash, randomUUID } from 'node:crypto'
import { AppError } from '../platform/errors.js'
import type { Analysis, Material, Sentence, Token } from '../../shared/contracts.js'

type AnalysisContent = Omit<Analysis, 'id' | 'sentenceId' | 'materialVersionId' | 'simulated' | 'createdAt'>

export function normalize(text: string) {
  return text.replace(/\r\n?/g, '\n').normalize('NFC')
}
export function digest(text: string) {
  return createHash('sha256').update(text).digest('hex')
}
export function tokenize(text: string, prefix: string, offset = 0): Token[] {
  const segmenter = new Intl.Segmenter('en', { granularity: 'word' })
  return [...segmenter.segment(text)]
    .filter((item) => item.segment.trim())
    .map((item, i) => ({
      id: prefix + '-t' + i,
      start: offset + item.index,
      end: offset + item.index + item.segment.length,
      text: item.segment,
      word: !!item.isWordLike
    }))
}
export function sentences(text: string, prefix: string): Sentence[] {
  const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' })
  return [...segmenter.segment(text)]
    .flatMap((item) => {
      const trimmed = item.segment.trim()
      if (!trimmed) return []
      const start = item.index + item.segment.indexOf(trimmed)
      return [{ start, end: start + trimmed.length, text: trimmed }]
    })
    .map((item, index) => {
      const id = prefix + '-s' + index
      return { ...item, index, id, tokens: tokenize(item.text, id, item.start) }
    })
}
export function createMaterial(input: { title: string; text: string; source: string }): Material {
  const id = randomUUID(),
    versionId = randomUUID(),
    text = normalize(input.text),
    now = new Date().toISOString()
  const parts = sentences(text, versionId)
  if (!parts.length || parts.length > 80) throw new AppError('INPUT_TOO_LARGE', '请提供 1—80 个英文句子。')
  if (parts.some((part) => part.tokens.filter((token) => token.word).length > 180))
    throw new AppError('SENTENCE_TOO_LONG', '有句子超过 180 词，请先拆分长句。')
  return {
    id,
    versionId,
    title: input.title,
    source: input.source,
    text,
    sentences: parts,
    createdAt: now,
    updatedAt: now,
    archived: false
  }
}
export function prepareSentenceAnalysis(sentence: Sentence) {
  const tokens = sentence.tokens.map((token, index) => ({
    id: 't' + index,
    text: token.text,
    word: token.word
  }))
  const sourceIds = new Map(tokens.map((token, index) => [token.id, sentence.tokens[index]!.id]))

  function sourceId(id: string) {
    const original = sourceIds.get(id)
    if (!original) throw new AppError('INVALID_ANALYSIS', '分析引用了不存在的词语。', 502)
    return original
  }

  return {
    input: { text: sentence.text, tokens },
    resolve(output: AnalysisContent): AnalysisContent {
      const analysis = {
        ...output,
        tokens: output.tokens.map((token) => ({ ...token, tokenId: sourceId(token.tokenId) })),
        clauses: output.clauses.map((clause) => ({
          ...clause,
          tokenIds: clause.tokenIds.map(sourceId),
          hostTokenIds: clause.hostTokenIds.map(sourceId)
        })),
        components: output.components.map((component) => ({
          ...component,
          tokenIds: component.tokenIds.map(sourceId),
          ...(component.hostTokenIds ? { hostTokenIds: component.hostTokenIds.map(sourceId) } : {})
        })),
        skeletonTokenIds: output.skeletonTokenIds.map(sourceId),
        expressions: output.expressions.map((expression) => ({
          ...expression,
          tokenIds: expression.tokenIds.map(sourceId)
        }))
      }
      validateAnalysis(analysis, sentence)
      return analysis
    }
  }
}

export function validateAnalysis(analysis: AnalysisContent, sentence: Sentence) {
  const available = new Set(sentence.tokens.map((token) => token.id))
  const seen = new Set<string>()
  for (const token of analysis.tokens) {
    if (!available.has(token.tokenId) || seen.has(token.tokenId))
      throw new AppError('INVALID_ANALYSIS', '词法结果与原文不一致。', 502)
    seen.add(token.tokenId)
  }
  if (sentence.tokens.some((token) => !seen.has(token.id)))
    throw new AppError('INVALID_ANALYSIS', '词法分析缺少部分词语。', 502)
  const check = (ids: string[]) => {
    if (new Set(ids).size !== ids.length || ids.some((id) => !available.has(id)))
      throw new AppError('INVALID_ANALYSIS', '分析引用了不存在的词语。', 502)
  }
  const clauses = new Map(analysis.clauses.map((clause) => [clause.id, clause]))
  const roots = analysis.clauses.filter((clause) => clause.parentId === null)
  if (roots.length !== 1 || roots[0]?.kind !== 'main' || roots[0].tokenIds.length !== available.size)
    throw new AppError('INVALID_ANALYSIS', '主句根节点需要覆盖完整原文。', 502)
  if (clauses.size !== analysis.clauses.length) throw new AppError('INVALID_ANALYSIS', '从句编号重复。', 502)
  for (const clause of analysis.clauses) {
    check(clause.tokenIds)
    check(clause.hostTokenIds)
    if (!clause.tokenIds.length) throw new AppError('INVALID_ANALYSIS', '从句范围为空。', 502)
    const ancestors = new Set([clause.id])
    let parent = clause.parentId
    while (parent) {
      const node = clauses.get(parent)
      if (!node || ancestors.has(parent)) throw new AppError('INVALID_ANALYSIS', '从句层级存在无效引用或循环。', 502)
      if (clause.tokenIds.some((id) => !node.tokenIds.includes(id)))
        throw new AppError('INVALID_ANALYSIS', '从句超出父结构范围。', 502)
      ancestors.add(parent)
      parent = node.parentId
    }
  }
  for (const component of analysis.components) {
    check(component.tokenIds)
    if (component.hostTokenIds) check(component.hostTokenIds)
  }
  for (const expression of analysis.expressions) check(expression.tokenIds)
  check(analysis.skeletonTokenIds)
}
export function score(levels: { meaning: number; grammar: number; naturalness: number; mechanics: number }) {
  const raw = Math.round(
    (levels.meaning * 40 + levels.grammar * 30 + levels.naturalness * 20 + levels.mechanics * 10) / 4
  )
  return Math.min(raw, levels.meaning === 0 ? 39 : levels.meaning === 1 ? 59 : levels.meaning === 2 ? 79 : 100)
}
