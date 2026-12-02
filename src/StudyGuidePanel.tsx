import { BookOpen, ChevronDown } from 'lucide-react'
import type { StudyGuide } from './contracts'

export function StudyGuidePanel({
  guide,
  onSentence,
}: {
  guide: StudyGuide
  onSentence(number: number): void
}) {
  return (
    <details className="study-guide" open>
      <summary>
        <BookOpen size={18} aria-hidden="true" />
        <span className="study-guide-title">全文导学</span>
        {guide.simulated && <span className="small muted">离线示例</span>}
        <ChevronDown className="study-guide-chevron" size={18} aria-hidden="true" />
      </summary>
      <div className="study-guide-content">
        <p>{guide.introduction}</p>
        <p>
          <strong>全文大意</strong> {guide.summary}
        </p>
        <div className="study-guide-grid">
          <section>
            <h3>重点学什么</h3>
            <ul>
              {guide.learningPoints.map((point, index) => (
                <li key={index}>
                  <strong>{point.title}</strong>
                  <p>{point.explanation}</p>
                  <button className="text-button" onClick={() => onSentence(point.sentenceNumber)}>
                    查看第 {point.sentenceNumber} 句
                  </button>
                </li>
              ))}
            </ul>
          </section>
          <section>
            <h3>建议怎么学</h3>
            <ol>
              {guide.studySteps.map((step, index) => <li key={index}>{step}</li>)}
            </ol>
          </section>
        </div>
      </div>
    </details>
  )
}
