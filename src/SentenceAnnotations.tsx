import { ArrowRight, X } from 'lucide-react'
import type { Analysis, Sentence } from './contracts'

export type Layer = 'plain' | 'pos' | 'components' | 'clauses'
export type StructureLayer = 'components' | 'clauses'

export const posNames: Record<string, string> = {
  NOUN: '名词',
  PROPN: '专有名词',
  VERB: '动词',
  AUX: '助动词',
  ADJ: '形容词',
  ADV: '副词',
  PRON: '代词',
  DET: '限定词',
  ADP: '介词',
  CCONJ: '并列连词',
  SCONJ: '从属连词',
  PART: '小品词',
  NUM: '数词',
  INTJ: '感叹词',
  PUNCT: '标点',
  X: '待确认',
}

const componentDescriptions = {
  subject: '交代句子谈论的人或事物。',
  verb_group: '表达主语的动作或状态。',
  object: '承接动词的动作或内容。',
  complement: '补足主语、宾语或谓语的意义。',
  adverbial: '补充时间、原因、条件、方式等背景。',
  modifier: '限定或描述另一个词或短语。',
}

const cleanLabel = (value: string) => value.split(/[:：]/, 1)[0]?.trim() || value

const clauseRelations = {
  main: '',
  relative: '修饰对象',
  content: '内容承接对象',
  adverbial: '补充说明的对象',
  nonfinite: '关联对象',
  coordinate: '并列对象',
}

export interface Annotation {
  key: string
  label: string
  tokenIds: string[]
  hostTokenIds: string[]
  explanation: string
  relationLabel: string
  style: string
  depth: number
  parentLabel?: string
  root?: boolean
}

export function annotationsFor(analysis: Analysis | undefined, layer: Layer): Annotation[] {
  if (!analysis) return []
  if (layer === 'components') {
    return analysis.components.map((item, index) => ({
      key: 'component-' + index,
      label: cleanLabel(item.label),
      tokenIds: item.tokenIds,
      hostTokenIds: item.hostTokenIds ?? [],
      explanation: item.explanation || componentDescriptions[item.role],
      relationLabel:
        item.role === 'modifier' ? '修饰对象' : item.role === 'adverbial' ? '补充说明的对象' : '',
      style: 'role-' + item.role,
      depth: 0,
    }))
  }
  if (layer !== 'clauses') return []
  const result: Annotation[] = []
  const append = (parentId: string | null, depth: number, parentLabel?: string) => {
    for (const clause of analysis.clauses.filter((item) => item.parentId === parentId)) {
      result.push({
        key: 'clause-' + clause.id,
        label: cleanLabel(clause.label),
        tokenIds: clause.tokenIds,
        hostTokenIds: clause.hostTokenIds,
        explanation: clause.explanation,
        relationLabel: clauseRelations[clause.kind],
        style: 'clause-' + clause.kind,
        depth,
        parentLabel,
        root: clause.kind === 'main',
      })
      append(clause.id, depth + 1, cleanLabel(clause.label))
    }
  }
  append(null, 0)
  return result
}

export function formatTokenSpan(sentence: Sentence, tokenIds: string[]) {
  const ids = new Set(tokenIds)
  let text = ''
  sentence.tokens.forEach((token, index) => {
    if (!ids.has(token.id)) return
    const previous = sentence.tokens[index - 1]
    if (text && previous) {
      text += ids.has(previous.id)
        ? sentence.text.slice(previous.end - sentence.start, token.start - sentence.start)
        : ' … '
    }
    text += token.text
  })
  return text
}

export function AnnotationChoices({
  sentence,
  annotations,
  selected,
  onSelect,
}: {
  sentence: Sentence
  annotations: Annotation[]
  selected?: string
  onSelect(item: Annotation): void
}) {
  const labelCounts = new Map<string, number>()
  for (const item of annotations)
    labelCounts.set(item.label, (labelCounts.get(item.label) ?? 0) + 1)
  return (
    <div className="annotation-choices" role="group" aria-label="标注片段">
      {annotations.map((item) => (
        <button
          id={'annotation-' + sentence.id + '-' + item.key}
          key={item.key}
          className={'annotation-chip ' + item.style}
          aria-pressed={item.key === selected}
          onClick={() => onSelect(item)}
        >
          {item.label}
          {(labelCounts.get(item.label) ?? 0) > 1 && (
            <span className="english"> · {formatTokenSpan(sentence, item.tokenIds)}</span>
          )}
        </button>
      ))}
    </div>
  )
}

export function AnnotationNote({
  sentence,
  item,
  onClear,
}: {
  sentence: Sentence
  item: Annotation
  onClear(): void
}) {
  const host = formatTokenSpan(sentence, item.hostTokenIds)
  return (
    <div className="annotation-note" role="region" aria-label="当前标注详情">
      <div className="row between">
        <strong>{item.label}</strong>
        <button className="icon-button" aria-label="清除高亮" onClick={onClear}>
          <X size={16} />
        </button>
      </div>
      <div className="annotation-pair">
        <div>
          <span>所选片段</span>
          <strong className="english">{formatTokenSpan(sentence, item.tokenIds)}</strong>
        </div>
        {host && (
          <>
            <ArrowRight size={17} aria-hidden="true" />
            <div className="annotation-host">
              <span>{item.relationLabel || '关联对象'}</span>
              <strong className="english">{host}</strong>
            </div>
          </>
        )}
      </div>
      {item.explanation && <p>{item.explanation}</p>}
      {(item.parentLabel || (!host && item.relationLabel)) && (
        <p className="annotation-context">
          {item.parentLabel && <>结构上归入「{item.parentLabel}」。</>}
          {!host && item.relationLabel && <>当前解析未标明具体{item.relationLabel}。</>}
        </p>
      )}
    </div>
  )
}

export function AnnotationList({
  sentence,
  annotations,
  selected,
  onSelect,
  layer,
}: {
  sentence: Sentence
  annotations: Annotation[]
  selected?: string
  onSelect(item: Annotation): void
  layer: StructureLayer
}) {
  return (
    <div className="annotation-inspector">
      <h3>{layer === 'clauses' ? '主句与从句' : '成分及作用'}</h3>
      {annotations.length ? (
        <div className="annotation-list">
          {annotations.map((item) => (
            <button
              key={item.key}
              className={'annotation-card ' + item.style}
              style={{ marginInlineStart: Math.min(item.depth, 4) * 12 }}
              aria-pressed={selected === item.key}
              onClick={() => onSelect(item)}
            >
              <strong>{item.label}</strong>
              <span className="english">{formatTokenSpan(sentence, item.tokenIds)}</span>
              {item.hostTokenIds.length > 0 && (
                <small>
                  {item.relationLabel || '关联对象'} ·{' '}
                  <span className="english">{formatTokenSpan(sentence, item.hostTokenIds)}</span>
                </small>
              )}
              {selected === item.key && item.explanation && <small>{item.explanation}</small>}
            </button>
          ))}
        </div>
      ) : (
        <p className="muted">
          当前解析没有可展示的{layer === 'clauses' ? '从句层次' : '句子成分'}。
        </p>
      )}
    </div>
  )
}
