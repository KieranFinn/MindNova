import { useRead } from '../../shared/useRead';
import { useState } from 'react';
import { practiceCoverage } from '../../shared/api/practice';
import { LazyDetails } from '../../shared/Fold';
import { inertRef } from '../../shared/Linger';
import { useConnection } from '../interactive/conversation';
import type { Entry, Practice } from './model';

interface Props {
  entries:Entry[];
  active:Practice;
  framework:string;
}

const size = 3;

/** 主界面只留一个展开项。清单不请求模型，不在作答前泄露关联分支或未来出题顺序。 */
export function Coverage(props: Props) {
  const { entries, active } = props;
  const [offset, turn] = useState(() => Math.floor(Math.max(0, entries.findIndex(v => v.id === active.id)) / size) * size);
  return <LazyDetails className="practice-coverage" title="图解关联" release>
    {closing => <div className="practice-links" ref={inertRef(closing)}>
      <Links {...props} offset={offset} turn={turn} />
    </div>}
  </LazyDetails>;
}

function Links({ entries, active, framework, offset, turn }: Props & { offset: number; turn: (value: number) => void }) {
  const { book } = useConnection();
  const first = entries[offset] ?? entries[0];
  // 清单只按首轮已答题、题数和存疑项变化。提示、解析与后续复练不改变图解覆盖。
  const progress = entries.slice(offset,offset+size).some(v=>v.id===active.id)
    ? [active.items.length,active.rounds[0].length,active.disputed].join('/') : '';
  const { data: rows, error, retry } = useRead([first.id, book.regionId, framework, progress],
    signal => practiceCoverage(first, book.regionId, signal), '关联清单暂时未读到。');
  const names = new Map<string,string>();
  if (rows?.length) for (const {session} of book.attached(active.messageId)) {
    const {record} = session.get();
    if (record.spec.title) names.set(record.id,record.spec.title);
  }
  return <>
    {error ? <div role="status">关联清单暂时未读到。
      <button type="button" className="text-button" onClick={retry}>重新读取</button>
    </div> : !rows ? <div role="status">正在核对本机案例…</div> : rows.map(row=>
      <section key={row.practiceId}>
        <strong>第 {row.number} 组{row.practiceId===active.id?' · 当前':''}</strong>
        {row.answered.map(q=><div key={q.number} className="practice-linked">
          <span>首轮第 {q.number} 题</span>
          <span>{q.views.length ? q.views.map(id=>names.get(id) ?? '已关联图解').join('、'):'文字解析'}</span>
        </div>)}
        {!!row.pendingLinked && <div>待答题中有 {row.pendingLinked} 道已关联，答后显示对应路径。</div>}
        {!!row.pendingGaps && <div>另有 {row.pendingGaps} 道待答题暂用文字解析。</div>}
        {!row.answered.length && !row.pendingLinked && !row.pendingGaps && <div>本组题目均存疑。</div>}
      </section>)}
    {entries.length>size && <div className="practice-page">
      {offset>0 && <button type="button" className="text-button" onClick={()=>turn(offset-size)}>较新几组</button>}
      {offset+size<entries.length && <button type="button" className="text-button" onClick={()=>turn(offset+size)}>更早几组</button>}
    </div>}
  </>;
}
