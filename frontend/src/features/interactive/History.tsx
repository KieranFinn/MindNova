import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { versions } from '../../shared/api/figures';
import { errorText } from '../../shared/api/core';
import { lessonFor } from './lesson';
import { Board } from './Board';
import type { FigureSession, Snapshot } from './library';
import { startingState, visibleControls, type FigureVersion } from './state';

const origin = { initial: '最初回答', save: '手动保存', snapshot: '更改前', restore: '恢复', patch: '追问调整', repair: '修图与案例讲解', lesson: '案例讲解' };

export function History({ session, value, frozen, dismiss, pause }: {
  session: FigureSession; value: Snapshot; frozen: boolean; dismiss: () => void; pause: () => void;
}) {
  const { record, state } = value;
  const [archive, setArchive] = useState<FigureVersion[]>([]);
  const [choice, setChoice] = useState<number>();
  const [error, setError] = useState('');
  const [tryAgain, reload] = useState(0);
  const { id, version } = record;
  const panel = useRef<HTMLDivElement>(null);
  const shown = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    versions(record, controller.signal).then(list => {
      if (controller.signal.aborted) return;
      const sorted = list.slice().sort((a, b) => b.version - a.version);
      setArchive(sorted);
      setChoice(prev => prev ?? sorted.find(v => v.version < version)?.version ?? sorted[0]?.version);
    }).catch(e => { if (!controller.signal.aborted) setError(errorText(e, '暂时读不到历史版本。')); });
    return () => controller.abort();
  }, [id, version, tryAgain]);
  const chosen = archive.find(v => v.version === choice);
  const before = chosen && startingState(chosen.spec, chosen.state);
  const summary = (spec: FigureVersion['spec'], value: typeof state) => {
    const {tour} = value;
    const name = lessonFor(spec).chapters[tour.path[tour.index]]?.title ?? '';
    return (tour.mode==='guide' ? '讲解' : '全图') + ' · ' + (tour.index+1) + ' ' + name;
  };
  useLayoutEffect(() => {
    const box = panel.current;
    if (!box || shown.current || (!chosen && !error)) return;
    shown.current = true;
    const parent = box.closest('.figure-sheet, .interaction-sheet, .message-scroll');
    const block = parent && box.offsetHeight >= parent.clientHeight ? 'start' : 'nearest';
    box.scrollIntoView({ block });
    box.querySelector<HTMLElement>('select,button')?.focus({ preventScroll: true });
  }, [chosen, error]);
  const restore = async () => {
    if (!chosen || frozen || value.retryAction) return;
    pause();
    try { await session.restore(chosen.version); dismiss(); }
    catch { /* 写入失败由图示的共用状态提示并保留原版本号。 */ }
  };
  return <div ref={panel} className="figure-history" aria-label="历史版本">
    <div className="figure-actions">
      <span>与当前对照</span>
      <select disabled={value.restoring || value.retryAction === 'restore'} value={choice} aria-label="选择历史版本" onChange={e => setChoice(Number(e.target.value))}>
        {archive.map(item => <option key={item.version} value={item.version}>
          版本 {item.version} · {origin[item.source]}
        </option>)}
      </select>
      {chosen && !frozen && <button type="button" onClick={restore} disabled={value.writing || value.conflict || !!value.retryAction}>
        恢复这个版本
      </button>}
      <button type="button" disabled={value.restoring} onClick={dismiss}>收起</button>
    </div>
    {error && <div className="error-text" role="alert">{error}
      <button type="button" className="text-button" disabled={value.restoring} onClick={() => reload(n => n + 1)}>重新读取</button>
    </div>}
    {chosen && before && <>
      <div className="figure-compare">
        <Board key={chosen.version} spec={chosen.spec} state={before} compare />
        <table>
          <thead><tr><th>参数</th><th>版本 {chosen.version}</th><th>当前</th></tr></thead>
          <tbody>
            {(chosen.spec.walk || record.spec.walk) && <tr><td>案例</td>
              <td>{chosen.spec.walk?.given ?? '无'}</td>
              <td className={chosen.spec.walk?.given === record.spec.walk?.given ? '' : 'changed'}>{record.spec.walk?.given ?? '无'}</td></tr>}
            {visibleControls(chosen.spec).map(c => <tr key={c.key}>
              <td>{c.label}</td><td>{before.params[c.key]}</td>
              <td className={state.params[c.key] !== before.params[c.key] ? 'changed' : ''}>{state.params[c.key] ?? '—'}</td>
            </tr>)}
            <tr><td>讲解位置</td><td>{summary(chosen.spec,before)}</td>
              <td className={summary(chosen.spec,before) === summary(record.spec,state) ? '' : 'changed'}>{summary(record.spec,state)}</td></tr>
            {record.spec.kind==='scene' && <tr><td>模拟时刻</td><td>{before.time.toFixed(2)} s</td>
              <td className={before.time===state.time?'':'changed'}>{state.time.toFixed(2)} s</td></tr>}
            <tr><td>缩放</td><td>{before.view.zoom.toFixed(2)}×</td>
              <td className={before.view.zoom === state.view.zoom ? '' : 'changed'}>{state.view.zoom.toFixed(2)}×</td></tr>
            {(['x', 'y', 'yaw', 'pitch'] as const).map((key, i) => {
              if (before.view[key] === state.view[key]) return null;
              const show = (n: number) => i < 2 ? (n * 100).toFixed(1) + '%' : (n * 180 / Math.PI).toFixed(1) + '°';
              return <tr key={key}><td>{['水平平移', '竖直平移', '旋转', '俯仰'][i]}</td>
                <td>{show(before.view[key])}</td><td className="changed">{show(state.view[key])}</td></tr>;
            })}
          </tbody>
        </table>
      </div>
      <div className="figure-caption">恢复会保留当前调整，生成一个新版本。</div>
    </>}
  </div>;
}
