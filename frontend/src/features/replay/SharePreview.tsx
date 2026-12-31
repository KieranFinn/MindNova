import { choiceText, outcome, values, type JourneyChapter } from './sharePacket';

type Props = {
  chapter: JourneyChapter; number: number; busy: boolean; drop: () => void;
  hasAnswer: boolean; showAnswer: boolean; toggleAnswer: () => void;
};

export function SharePreview({ chapter:c, number, busy, drop,
  hasAnswer, showAnswer, toggleAnswer }: Props) {
  return <article className="share-chapter">
    <div className="share-actions">
      <strong>{number} · {c.label}{c.version && ' · 版本 ' + c.version}</strong>
      {hasAnswer && <button className="text-button" disabled={busy} onClick={toggleAnswer}>
        {showAnswer ? '只留问题' : '恢复回答'}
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

  </article>;
}
