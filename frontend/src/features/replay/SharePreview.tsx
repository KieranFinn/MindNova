import { LazyDetails } from '../../shared/Fold';
import { ErrorBoundary } from '../../shared/ErrorBoundary';
import { Board } from '../interactive/Board';
import { choiceText, outcome, values, type JourneyChapter } from './sharePacket';

type Props = {
  chapter: JourneyChapter; number: number; busy: boolean; drop: () => void;
  hasFigure: boolean; showFigure: boolean; toggleFigure: () => void;
  hasAnswer: boolean; showAnswer: boolean; toggleAnswer: () => void;
};

export function SharePreview({ chapter:c, number, busy, drop, hasFigure, showFigure, toggleFigure,
  hasAnswer, showAnswer, toggleAnswer }: Props) {
  const { figure } = c;
  return <article className="share-chapter">
    <div className="share-actions">
      <strong>{number} · {c.label}{c.version && ' · 版本 ' + c.version}</strong>
      {hasAnswer && <button className="text-button" disabled={busy} onClick={toggleAnswer}>
        {showAnswer ? '只留问题' : '恢复回答'}
      </button>}
      {hasFigure && <button className="text-button" disabled={busy} onClick={toggleFigure}>
        {showFigure ? '移除图解' : '恢复图解'}
      </button>}
      <button className="text-button" disabled={busy} onClick={drop}>移除本章</button>
    </div>
    {c.references?.length && <p className="muted">相关章节　{c.references.join('、')}</p>}
    {c.text && <p className="share-prose">{c.text}</p>}
    {c.options?.map((_,i) => <p key={i} className="share-prose">{choiceText(c,i)}</p>)}
    {c.baseline && <p>初值　{values(c.baseline)}</p>}
    {c.baselineReadings?.length && <p>初值读数　{c.baselineReadings.join('　')}</p>}
    {outcome(c) && <p className="share-prose">{outcome(c)}</p>}
    {c.notes?.map((n,i) => <p key={i} className="muted">{n}</p>)}
    {figure && <LazyDetails title={<>随文件提供图解 · 版本 {figure.version} · {figure.spec.title}</>} release>
      {() => <>
        <ErrorBoundary fallback={<p>预览不可用，仍可查看数据。</p>}>
          <Board spec={figure.spec} state={figure.state} prepaint />
        </ErrorBoundary>
        <details><summary>查看全部图解参数、案例及讲解</summary>
          <pre className="share-prose">{JSON.stringify(figure,null,2)}</pre>
        </details>
      </>}
    </LazyDetails>}
  </article>;
}
