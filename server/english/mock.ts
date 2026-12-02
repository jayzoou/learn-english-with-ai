import type { Sentence, Token } from '../../shared/contracts.js'
import { tokenize } from './text.js'

export const exampleText =
  'The article that you shared explains why sleep matters. When we learn something new, our brains need time to make connections. Small steps, taken consistently, can lead to meaningful progress.'
const nouns = new Set(['article', 'sleep', 'time', 'brains', 'connections', 'steps', 'progress'])
const verbs = new Set(['shared', 'explains', 'matters', 'learn', 'need', 'make', 'taken', 'lead'])
const meanings: Record<string, string> = {
  the: '这／该',
  article: '文章',
  that: '关系代词',
  you: '你',
  shared: '分享',
  explains: '解释',
  why: '为什么',
  sleep: '睡眠',
  matters: '重要',
  when: '当……时',
  we: '我们',
  learn: '学习',
  something: '一些事情',
  new: '新的',
  our: '我们的',
  brains: '大脑',
  need: '需要',
  time: '时间',
  to: '不定式标记',
  make: '建立',
  connections: '联系',
  small: '小的',
  steps: '步伐',
  taken: '采取',
  consistently: '持续地',
  can: '能够',
  lead: '带来',
  meaningful: '有意义的',
  progress: '进步'
}
export function mockResponse(task: string, raw: unknown): unknown {
  const input = raw as Record<string, unknown>
  if (task === 'lesson') {
    const sentences = input.sentences as { text: string; number: number }[]
    const result = sentences.find((sentence) => sentence.text.includes('lead to meaningful progress'))
    if (result)
      return {
        items: [
          {
            kind: 'phrase',
            expression: 'lead to',
            meaning: '导致，促成',
            usage: '后接名词或动名词来说明结果。',
            quote: 'lead to meaningful progress',
            sentenceNumber: result.number
          },
          {
            kind: 'pattern',
            expression: '[行动] can lead to [结果]',
            meaning: '一种做法可以带来某个结果',
            usage: '用来解释可能的因果关系。',
            quote: 'can lead to meaningful progress',
            sentenceNumber: result.number
          }
        ],
        substitution: {
          itemNumber: 2,
          frame: '___ can lead to ___.',
          prompt: '替换行动和结果，写一句关于日常习惯的完整英文句。'
        },
        composition: { itemNumber: 1, prompt: '用 lead to 独立写一句英文，说明团队合作能带来什么变化。' }
      }
    const quote = (sentences[0]!.text.match(/^\S+(?:\s+\S+){0,3}/)?.[0] ?? sentences[0]!.text).slice(0, 100)
    return {
      items: [
        {
          kind: 'phrase',
          expression: quote,
          meaning: '离线示例片段',
          usage: '正式模式会提取适合迁移的表达。',
          quote,
          sentenceNumber: sentences[0]!.number
        }
      ],
      substitution: { itemNumber: 1, frame: '___ ' + quote, prompt: '尝试换个主语，把选出的片段放入新句。' },
      composition: { itemNumber: 1, prompt: '用选出的表达写一句与日常生活有关的英文。' }
    }
  }
  if (task === 'studyGuide') {
    const example = (input.sentences as { text: string }[]).map((sentence) => sentence.text).join(' ') === exampleText
    return example
      ? {
          introduction: '一段关于睡眠与学习的说明性短文，句式简洁，也用了几种从句和修饰结构。',
          summary: '短文先指出睡眠的重要性，再说明大脑需要时间为新知识建立联系。最后强调持续的小步行动可以带来进步。',
          learningPoints: [
            { title: '关系从句', explanation: 'that you shared 修饰 article，说明是哪篇文章。', sentenceNumber: 1 },
            {
              title: '时间状语从句',
              explanation: 'When we learn something new 提供后面主句发生的背景。',
              sentenceNumber: 2
            },
            {
              title: '表达结果的搭配',
              explanation: 'lead to meaningful progress 用 lead to 把行动与结果连起来。',
              sentenceNumber: 3
            }
          ],
          studySteps: [
            '先读三句，各用一句中文说出中心意思，再看上方概括。',
            '点开第 1 句找主干，然后用 that 从句描述一本你读过的书。',
            '用 Small steps can lead to … 写一个关于自己学习习惯的例句。'
          ]
        }
      : {
          introduction: '这是离线演示导学，自定义材料的文体由真实模型判断。',
          summary: '试着给每句圈出主要动作，再用自己的话把它们串成一两句概括。',
          learningPoints: [
            {
              title: '主语和主要动词',
              explanation: '选第 1 句，尝试找出谁做了什么，再与解析结果对照。',
              sentenceNumber: 1
            }
          ],
          studySteps: ['先用一句中文概括第 1 句。', '找出第 1 句的主要动词，并用同一个动词另造一句。']
        }
  }
  if (task === 'analyze') {
    const sentence = input.sentence as Pick<Sentence, 'text'> & { tokens: Pick<Token, 'id' | 'text' | 'word'>[] },
      ts = sentence.tokens
    const find = (word: string) => ts.find((token) => token.text.toLowerCase() === word)?.id
    const between = (start: string, end: string) => {
      const a = ts.findIndex((token) => token.text.toLowerCase() === start),
        b = ts.findIndex((token) => token.text.toLowerCase() === end)
      return a >= 0 && b >= a ? ts.slice(a, b + 1).map((token) => token.id) : []
    }
    const first = sentence.text.startsWith('The article that')
    const all = ts.map((token) => token.id)
    return {
      translation: first
        ? '你分享的那篇文章解释了睡眠为什么重要。'
        : sentence.text.startsWith('When we learn')
          ? '当我们学习新事物时，大脑需要时间建立联系。'
          : sentence.text.startsWith('Small steps')
            ? '持续迈出的小步，可以带来有意义的进步。'
            : '演示模式不为任意原文提供真实翻译。',
      explanation: first
        ? '先抓住主干 The article explains …。that you shared 修饰 article；why sleep matters 表达被解释的内容。'
        : '演示说明：先找到动作，再观察修饰部分与动作的关系。正式模式将根据当前句子生成解释。',
      tokens: ts.map((token) => {
        const w = token.text.toLowerCase()
        const pos = !token.word
          ? 'PUNCT'
          : nouns.has(w)
            ? 'NOUN'
            : verbs.has(w)
              ? 'VERB'
              : ['the', 'our'].includes(w)
                ? 'DET'
                : ['you', 'we', 'something', 'that'].includes(w)
                  ? 'PRON'
                  : ['new', 'small', 'meaningful'].includes(w)
                    ? 'ADJ'
                    : w === 'can'
                      ? 'AUX'
                      : w === 'to'
                        ? 'PART'
                        : ['why', 'consistently'].includes(w)
                          ? 'ADV'
                          : w === 'when'
                            ? 'SCONJ'
                            : 'X'
        return {
          tokenId: token.id,
          lemma: w,
          pos,
          meaning: meanings[w] ?? '',
          morphology: w === 'shared' ? '过去式' : w === 'explains' ? '第三人称单数' : ''
        }
      }),
      clauses: [
        {
          id: 'main',
          parentId: null,
          kind: 'main',
          tokenIds: all,
          hostTokenIds: [],
          label: '主句',
          explanation: '整句话的主要结构。'
        },
        ...(first
          ? [
              {
                id: 'relative',
                parentId: 'main',
                kind: 'relative',
                tokenIds: between('that', 'shared'),
                hostTokenIds: find('article') ? [find('article')] : [],
                label: '关系从句',
                explanation: 'that you shared 修饰 article，说明是哪一篇文章。'
              },
              {
                id: 'content',
                parentId: 'main',
                kind: 'content',
                tokenIds: between('why', 'matters'),
                hostTokenIds: find('explains') ? [find('explains')] : [],
                label: '宾语从句',
                explanation: 'why sleep matters 是 explains 的宾语内容。'
              }
            ]
          : [])
      ],
      components: first
        ? [
            {
              role: 'subject',
              tokenIds: ts.slice(0, 5).map((t) => t.id),
              label: '主语',
              hostTokenIds: [],
              explanation: '全句谈论的是你分享的那篇文章。'
            },
            {
              role: 'verb_group',
              tokenIds: [find('explains')],
              label: '谓语动词',
              hostTokenIds: [],
              explanation: '说明这篇文章做了什么。'
            },
            {
              role: 'object',
              tokenIds: between('why', 'matters'),
              label: '宾语',
              hostTokenIds: [],
              explanation: '交代文章解释的内容。'
            },
            {
              role: 'modifier',
              tokenIds: between('that', 'shared'),
              label: '后置定语',
              hostTokenIds: [find('article')],
              explanation: '修饰 article，限定为你分享的那一篇。'
            }
          ]
        : [],
      skeletonTokenIds: first
        ? [ts[0]?.id, find('article'), find('explains'), ...between('why', 'matters')].filter(Boolean)
        : all,
      expressions: first
        ? [{ tokenIds: between('sleep', 'matters'), meaning: '睡眠很重要；matter 在这里作动词。' }]
        : [],
      goalIds: first ? ['relative', 'content'] : ['nonfinite', 'collocation'],
      ambiguities:
        first || exampleText.includes(sentence.text) ? [] : ['当前是固定规则演示；任意文本的真实分析需要 live 模式。']
    }
  }
  if (task === 'backtranslation') {
    const sentence = String(input.sentence ?? '')
    if (sentence.startsWith('The article that you shared'))
      return {
        prompt: '你分享的那篇文章解释了睡眠为什么重要。',
        guidance: '先确定主句在说什么，再用修饰语说明是哪篇文章。',
        semanticUnits: ['文章由你分享', '文章解释了睡眠的重要性']
      }
    if (sentence.startsWith('When we learn something new'))
      return {
        prompt: '当我们学习新事物时，大脑需要时间来建立联系。',
        guidance: '先表达需要什么，再补上动作发生的时间。',
        semanticUnits: ['学习新事物的时间背景', '大脑需要时间建立联系']
      }
    if (sentence.startsWith('Small steps,'))
      return {
        prompt: '持续采取的小行动可以带来有意义的进步。',
        guidance: '先写出行动和结果，再考虑把“持续”放在哪里。',
        semanticUnits: ['小行动需要持续', '这样的行动可以带来进步']
      }
    return {
      prompt: '坚持采取行动，会逐渐带来改变。',
      guidance: '这是离线演示题面。正式模式会根据你选的句子准备忠实的中文译文。',
      semanticUnits: ['持续行动', '逐步发生改变']
    }
  }
  if (task === 'grade') {
    if (input.task === 'substitution' || input.task === 'composition') {
      const answer = String(input.answer ?? '')
      const wrongVerb = answer.match(/\blead to improve\b/i)
      return {
        status: 'graded',
        levels: { meaning: 3, grammar: wrongVerb ? 2 : 4, naturalness: 3, mechanics: 4 },
        targetAchievement: wrongVerb ? 2 : 4,
        summary: '离线演示批注。正式模式会根据题目和你的答案核对目标表达。',
        semanticChecks: ((input.semanticUnits as string[]) ?? []).map((point) => ({
          point,
          status: wrongVerb ? 'unclear' : 'expressed',
          reason: '检查目标表达和它后面的成分。'
        })),
        issues: wrongVerb
          ? [
              {
                quote: wrongVerb[0],
                category: 'grammar',
                severity: 'major',
                reason: '短语 lead to 的 to 是介词，后接名词或动名词。',
                suggestion: '用名词 improvement，或改成 improving。'
              }
            ]
          : [],
        revisedText: wrongVerb ? answer.replace(/\blead to improve\b/i, 'lead to improving') : answer,
        reviewReasons: []
      }
    }
    const answer = String(input.answer ?? ''),
      reference = String(input.reference ?? '')
    const exact =
      answer
        .trim()
        .toLowerCase()
        .replace(/[.!?]$/g, '') ===
      reference
        .trim()
        .toLowerCase()
        .replace(/[.!?]$/g, '')
    const wrongVerb = answer.match(/\bexplain\b/),
      hasAgreementIssue = !!wrongVerb && /\bthe article\b/i.test(answer)
    return {
      status: 'graded',
      levels: exact
        ? { meaning: 4, grammar: 4, naturalness: 4, mechanics: 4 }
        : { meaning: 3, grammar: 2, naturalness: 3, mechanics: 3 },
      targetAchievement: input.target === null ? null : exact ? 4 : 2,
      summary: '这是演示评分，用于体验反馈流程，不代表对真实语言能力的评价。',
      semanticChecks: ((input.semanticUnits as string[]) ?? []).map((point) => ({
        point,
        status: exact ? 'expressed' : 'unclear',
        reason: '演示结果；正式模式会分析你实际表达的意思。'
      })),
      issues: hasAgreementIssue
        ? [
            {
              quote: wrongVerb[0],
              category: 'grammar',
              severity: 'minor',
              reason: '主句主语 article 是第三人称单数。',
              suggestion: '将 explain 改为 explains。'
            }
          ]
        : [],
      revisedText: hasAgreementIssue ? answer.replace(/\bexplain\b/, 'explains') : reference || answer,
      reviewReasons: []
    }
  }
  if (task === 'revise') {
    const text = String(input.text ?? ''),
      ts = tokenize(text, 'draft')
    const bad = ts.find((token) => token.text === 'is' && text.startsWith('I '))
    return {
      summary: bad ? 'I 后的 be 动词应使用 am。' : '演示检查已完成。正式模式会逐项检查你自己的文字。',
      patches: bad
        ? [
            {
              fromTokenId: bad.id,
              toTokenId: bad.id,
              replacement: 'am',
              reason: '第一人称单数 I 与 am 搭配。',
              kind: 'correction'
            }
          ]
        : []
    }
  }
  if (task === 'continue')
    return {
      candidates: [
        'What matters most is making a little progress every day.',
        'I want to put this idea into practice in my own life.',
        'This is something that I would like to understand better.'
      ]
    }
  return {
    explanation: '先找到句子的主语和谓语，再观察修饰它们的部分。这里是演示讲解；live 模式会根据选中内容回答你的问题。'
  }
}
