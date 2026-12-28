import { useCallback, useMemo, useRef, useState } from 'react';
import type { Frame } from './frames';

const categories = ['全部', '对话', '练习', '实验与图解', '知识与洞见', '结构'] as const;
function category({ step }: Frame) {
  if (step.kind === 'study') {
    if (step.data.activity.startsWith('practice.')) return '练习';
    if (step.data.activity.startsWith('figure.')) return '实验与图解';
    return '知识与洞见';
  }
  if (step.kind === 'ask' || step.kind === 'sent') return '对话';
  if (step.kind === 'diagram') return '实验与图解';
  if (step.kind === 'knowledge' || step.kind === 'forget' || step.kind === 'report') return '知识与洞见';
  return '结构';
}

export function ReplayFinder({ frames, seek, index }: { frames: Frame[]; seek:(i:number) => void; index:number }) {
  const [filter, change] = useState('全部');
  const [key, type] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const text = key.trim().toLocaleLowerCase();
  const searching = !!text;
  const corpus = useMemo(() => searching && frames.map((frame, i) => {
    const hint = frame.step.kind === 'study' ? frame.step.data.hint : '';
    return [frame.headline, ...frame.step.texts, hint, String(i + 1)].join(' ').toLocaleLowerCase();
  }), [frames, searching]);
  // 只在换回放时分类。输入关键词只搜索当前类别，切换类别仍沿用关键词。
  const groups = useMemo(() => {
    const byType = new Map<string, number[]>(categories.map(c => [c, []]));
    frames.forEach((frame, i) => {
      byType.get(category(frame))!.push(i);
      byType.get('全部')!.push(i);
    });
    return new Map([...byType].filter(([, rows]) => rows.length));
  }, [frames]);
  const matches = useCallback((i: number) => !corpus || corpus[i].includes(text), [corpus, text]);
  const results = useMemo(() => {
    const rows = groups.get(filter) ?? [];
    return searching ? rows.filter(matches) : filter === '全部' ? [] : rows;
  }, [groups, filter, searching, matches]);
  const after = results.findIndex(i => i >= index);
  const present = results[after] === index;
  const multiple = results.length > 1;
  const canSeek = multiple || (results.length === 1 && !present);
  const previous = () => seek(results[after - 1] ?? results[results.length - 1]);
  return <form className="replay-finder" role="search"
    onFocus={e => { if (!e.currentTarget.contains(e.relatedTarget)) seek(index); }}
    onSubmit={e => {
      e.preventDefault();
      if (!canSeek) return;
      if (!multiple) field.current?.focus({ preventScroll: true });
      seek(results[present ? after + 1 : after] ?? results[0]);
    }}>
    {groups.size > 2 && <select aria-label="定位学习活动" value={filter} onChange={e => {
      const target = e.currentTarget.value;
      change(target);
      if (target === '全部' && !searching) return;
      const first = groups.get(target)?.find(matches);
      if (first !== undefined) seek(first);
    }}>{[...groups.keys()].map(c => <option key={c}>{c}</option>)}</select>}
    <input ref={field} type="search" placeholder="步骤、题干或关键词" aria-label="查找回放步骤" value={key}
      onChange={e => type(e.currentTarget.value)} />
    {(searching || filter !== '全部') && <>
      <span>{present ? after + 1 + ' / ' : ''}{results.length}</span>
      {multiple && <button className="text-button" type="button" aria-label="上一个结果" onClick={previous}>↑</button>}
      {canSeek && <button className="text-button" type="submit" aria-label="下一个结果">↓</button>}
    </>}
  </form>;
}
