import { BookOpen, ChevronDown, PencilLine } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { Lesson } from './contracts'

type Homework = Lesson['homework'][number]

export function LessonPanel({
  lesson,
  onSentence,
  renderHomework,
}: {
  lesson: Lesson
  onSentence(number: number): void
  renderHomework(exercise: Homework): ReactNode
}) {
  const [exerciseId, setExerciseId] = useState('')
  const selected = lesson.homework.find((exercise) => exercise.id === exerciseId)
  return (
    <details className="study-guide lesson-panel" open>
      <summary>
        <BookOpen size={18} aria-hidden="true" />
        <span className="study-guide-title">词组与实用句型</span>
        {lesson.simulated && <span className="small muted">离线示例</span>}
        <ChevronDown className="study-guide-chevron" size={18} aria-hidden="true" />
      </summary>
      <div className="study-guide-content">
        <ul className="lesson-expressions">
          {lesson.items.map((item, index) => (
            <li key={index}>
              <div className="lesson-expression-heading">
                <span className="pos-tag">{item.kind === 'phrase' ? '词组' : '句型'}</span>
                <strong className="english">{item.expression}</strong>
              </div>
              <p>{item.meaning}</p>
              <p className="muted">{item.usage}</p>
              <blockquote className="english">{item.quote}</blockquote>
              <button className="text-button" onClick={() => onSentence(item.sentenceNumber)}>
                查看第 {item.sentenceNumber} 句原文
              </button>
            </li>
          ))}
        </ul>
        <section className="lesson-homework">
          <h3>
            <PencilLine size={17} aria-hidden="true" /> 本课作业
          </h3>
          <div className="lesson-actions" role="group" aria-label="选择作业">
            {lesson.homework.map((exercise) => (
              <button
                key={exercise.id}
                className={exercise.id === exerciseId ? 'primary' : 'secondary'}
                aria-pressed={exercise.id === exerciseId}
                onClick={() => setExerciseId(exercise.id)}
              >
                {exercise.instruction}
              </button>
            ))}
          </div>
          {selected && (
            <div className="lesson-task" key={selected.id}>
              <p className="lesson-target">
                目标表达 <strong className="english">{selected.targetLabel}</strong>
              </p>
              {renderHomework(selected)}
            </div>
          )}
        </section>
      </div>
    </details>
  )
}
