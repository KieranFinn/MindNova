import { Fold } from '../../shared/Fold';
import { materialQuery } from './materialSearch';
import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { label, signalOf, stamp, type RecordEntry, type Windowed } from './records';

interface Props {
  data: Windowed;
  topic: string;
  selected: string;
  release: () => void;
}
const pageSize = 24;
type Jump = { id: string; top: number; link: number };

// 窄窗与矮窗只有外层可滚动。
function viewport(list: HTMLDivElement) {
  return getComputedStyle(list).overflowY === 'visible'
    ? list.closest<HTMLElement>('.research-workspace') ?? list : list;
}

export function Timeline({ data, topic, selected, release }: Props) {
  const [filter, search] = useState('');
  const [kind, specify] = useState('');
  const [latest, order] = useState(true);
  const [amount, more] = useState(pageSize);
  const [trail, navigate] = useState<Jump[]>([]);
  const scroll = useRef<HTMLDivElement>(null);
  const returnTo = useRef<Jump>();
  const backButton = useRef<HTMLButtonElement>(null);
  const [open, expand] = useState('');
  const query = useDeferredValue(filter.trim());
  const scope = useMemo(() => topic ? data.rows.filter(row => topic === row.topic) : data.rows, [data, topic]);
  const types = useMemo(() => [...new Set(scope.map(row => row.kind))], [scope]);
  const rows = useMemo(() => {
    const matches = materialQuery(query);
    const results = scope.filter(row => (!kind || kind === row.kind)
      && (!query || matches([row.title, row.summary, row.source.excerpt, row.id, row.batch, row.batchTitle,
        data.topics.get(row.topic)].join('\n').toLocaleLowerCase())));
    return latest ? results.reverse() : results;
  }, [scope, data.topics, query, kind, latest]);
  const focused = data.index.get(trail[trail.length - 1]?.id ?? selected);
  useLayoutEffect(() => {
    const list = scroll.current;
    if (!list) return;
    const previous = returnTo.current;
    returnTo.current = undefined;
    if (previous) {
      // 返回展开项时先恢复完整高度，避免位置被刚挂载的折叠内容截短。
      const card = list.querySelector('.rs-row-entry[data-active]');
      list.dataset.restoring = '';
      viewport(list).scrollTop = previous.top;
      delete list.dataset.restoring;
      card?.querySelectorAll<HTMLButtonElement>('.rs-wire button')[previous.link]?.focus({ preventScroll: true });
    } else if (focused) {
      viewport(list).scrollTop = 0;
      backButton.current?.focus({ preventScroll: true });
    }
  }, [focused]);
  useLayoutEffect(() => {
    more(pageSize);
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [query, kind, latest]);
  const follow = (id: string, link: number) => {
    if (!scroll.current || !data.index.has(id)) return;
    const top = viewport(scroll.current).scrollTop;
    navigate(list => [...list.slice(-31), { id, top, link }]);
  };
  const back = () => {
    if (!trail.length) return release();
    returnTo.current = trail[trail.length - 1];
    navigate(list => list.slice(0,-1));
  };
  return <>
    {focused ? <div className="rs-row">
      <button type="button" className="small-button" ref={backButton} onClick={back}>
        ← {trail.length > (selected ? 0 : 1) ? '上一条记录' : '返回列表'}
      </button>
      <span className="rs-caption">查看关联记录 · {data.topics.get(focused.topic)}</span>
    </div> : <div className="rs-row rs-find">
      <input type="search" value={filter} maxLength={200} aria-label="定位记录"
        placeholder="按标题、摘要、短摘或编号查找" onChange={event => search(event.target.value)} />
      {types.length > 1 && <select aria-label="按类型筛选" value={kind} onChange={event => specify(event.target.value)}>
        <option value="">全部类型</option>
        {types.map(tag => <option key={tag} value={tag}>{label(tag)}</option>)}
      </select>}
      {scope.length > 1 && <button type="button" className="text-button" title="切换记录顺序" onClick={() => order(!latest)}>
        {latest ? '最近在前 ↓' : '从头看 ↑'}
      </button>}
    </div>}
    <div className="rs-scroll rs-timeline" ref={scroll}>
      {!focused && !rows.length && <div className="empty-panel">当前范围里没有找到匹配记录。</div>}
      {(focused ? [focused] : rows.slice(0,amount)).map(row => <RecordCard key={row.id} row={row}
        data={data} follow={follow} focused={!!focused} open={!!focused || open === row.id}
        toggle={() => expand(value => value === row.id ? '' : row.id)} />)}
      {!focused && rows.length > amount && <button className="button secondary full-width" onClick={() => more(n => n + pageSize)}>
        继续查看 · 还有 {rows.length - amount} 条
      </button>}
    </div>
  </>;
}

interface Card {
  row: RecordEntry;
  data: Windowed;
  open: boolean;
  focused: boolean;
  toggle: () => void;
  follow: (id: string, link: number) => void;
}
function RecordCard({ row, data, open, focused, toggle, follow }: Card) {
  const note = signalOf(row);
  const count = row.next.length + row.links.length;
  return <article className="rs-row-entry" data-kind={row.kind} data-active={open || undefined}>
    <div className="rs-meta">
      <span className="rs-tag">{label(row.kind)}</span>
      <span>{label(row.source.role)} · 第 {row.source.turn} 轮</span>
      <span>{data.topics.get(row.topic)}</span>
      {note && <span className="rs-note">{note}</span>}
    </div>
    <h3><bdi>{row.title}</bdi></h3>
    <p className="rs-copy" dir="auto">{row.summary}</p>
    {!focused && <button type="button" className="small-button rs-expand" onClick={toggle} aria-expanded={open}>
      {open ? '收起' : count ? '查看来源与关联 · ' + count : '查看来源'}
    </button>}
    <Fold open={open}><Origin row={row} data={data} follow={follow} /></Fold>
  </article>;
}

function Origin({ row, data, follow }: Pick<Card, 'row' | 'data' | 'follow'>) {
  const path = (edges: RecordEntry['links'], backwards: boolean) => edges.length > 0 &&
    <div className="rs-wire">
      <strong>{backwards ? '这条记录指向' : '之后的变化'}</strong>
      {edges.map((item, i) => <button key={item.rel + '/' + item.to} type="button"
        onClick={() => follow(item.to, backwards ? i : row.links.length + i)}>
        <span>{label(item.rel)}</span><bdi>{data.index.get(item.to)?.title || item.to}</bdi>
      </button>)}
    </div>;
  return <div className="rs-origin">
    <div className="rs-caption">
      <span>短摘 · 第 {row.source.turn} 轮开始于 {stamp(row.source.turnStartedAt)}</span>
      <span>批次 {row.batch} · {row.batchTitle} · {row.id}</span>
    </div>
    <blockquote dir="auto">{row.source.excerpt}</blockquote>
    {path(row.links, true)}
    {path(row.next, false)}
    <p className="rs-caption">以上为外部讨论的局部短摘和整理关系，未包含完整对话。</p>
  </div>;
}
