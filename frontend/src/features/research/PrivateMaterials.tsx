import { Rail } from '../../shared/Rail';
import { useMemo, useState } from 'react';
import { Fold } from '../../shared/Fold';
import { useFeedback } from '../../shared/useFeedback';
import type { Entry, Link, PrivateMessage, PrivateNode } from '../../shared/api/research';
import { CopyButton } from '../../shared/CopyButton';
import { label, stamp } from './records';
import type { QuoteSummary } from './PrivateReading';
import { matchStart, materialQuery, snippet, textEnd } from './materialSearch';
import { RelatedSummaries } from './RelatedSummaries';

const pageSize = 12;
const kinds = {message: '消息', progress: '过程记录', attachment: '附加材料'};
type Scope = 'entries' | 'sources';
type LinkRecord = {entry: Entry; next: Link[]};

function indexEntries(rows: Entry[]) {
  const index = new Map<string, LinkRecord>();
  for (const entry of rows) index.set(entry.id,{entry, next: []});
  for (const row of rows) {
    for (const edge of row.links) index.get(edge.to)?.next.push({to: row.id, rel: edge.rel});
  }
  return index;
}

/** 历史回答即使包含完整 HTML 或图示指令，也只渲染原始文本。 */
function Original({row, keyword, preview = true}: {row: PrivateMessage; keyword: string; preview?: boolean}) {
  const [shown, expand] = useState(false);
  const [size, more] = useState(6000);
  const [beginning, restart] = useState('');
  const hit = useMemo(() => matchStart(row.text, keyword), [row.text, keyword]);
  const start = hit > 140 && beginning !== keyword ? hit : 0;
  const end = textEnd(row.text, start + size);
  return <div className="rn-original">
    <button type="button" aria-expanded={shown} onClick={() => expand(!shown)} className="rn-open">
      <span className="rn-line rn-hint">
        <span>{label(row.role)} · 第 {row.turn} 轮 · {kinds[row.kind]}</span>
        <span>{shown ? '收起原文 ↑' : '展开原文 ↓'}</span>
      </span>
      {preview && !shown && <span dir="auto">{snippet(row.text,keyword,hit)}</span>}
    </button>
    <Fold open={shown}>
      {hit > 140 && <button type="button" className="text-button" onClick={() => restart(start ? keyword : '')}>
        {start ? '从头阅读' : '回到匹配处'}
      </button>}
      <p className="rn-quote" dir="auto">{row.text.slice(start,end)}</p>
      <div className="rn-line">
        {end < row.text.length && <button type="button" className="text-button" onClick={() => more(n => n+6000)}>继续阅读全文</button>}
        <CopyButton text={() => row.text} label="复制整条原文" />
      </div>
    </Fold>
  </div>;
}

function Edges({edges, index, later}: {edges: Link[]; index: Map<string,LinkRecord>; later?: boolean}) {
  const [count, expand] = useState(pageSize);
  if (!edges.length) return null;
  return <div className="rn-edges">
    <strong>{later ? '后续变化' : '引用关系'}</strong>
    {edges.slice(0,count).map(edge => {
      const target = index.get(edge.to)?.entry;
      const relation = label(edge.rel);
      return target ? <details key={edge.rel + '/' + edge.to}>
        <summary>{relation} · {target.title}</summary>
        <span>{label(target.kind)} · 第 {target.source.turn} 轮</span>
        <p dir="auto">{target.summary}</p>
      </details> : null;
    })}
    {edges.length > count && <button type="button" className="text-button" onClick={() => expand(n => n+pageSize)}>
      更多关联 · 还有 {edges.length-count} 条
    </button>}
  </div>;
}

interface Reading {
  page: PrivateNode;
  active: boolean;
  onQuote?: QuoteSummary;
}

function Cite({page, row, onQuote}: Pick<Reading, 'page' | 'onQuote'> & {row: Entry}) {
  const [added, mark] = useFeedback<true>();
  return <div className="rn-cite">
    <button type="button" className="small-button" disabled={!onQuote || added}
      title="只把当前摘要放进草稿，发送前可以修改"
      onClick={() => { if (onQuote?.(page,row)) mark(true); }}>{added ? '已在草稿中' : '引用摘要到草稿'}</button>
    <CopyButton text={() => row.summary} label="复制摘要" />
  </div>;
}

function RecordRow({row, index, page, onQuote, active}: Reading & {row: Entry; index: Map<string,LinkRecord>}) {
  const [open, toggle] = useState(false);
  const later = index.get(row.id)?.next ?? [];
  const count = row.links.length + later.length;
  const original = row.source;
  return <article className="rn-record">
    <div className="rn-top">
      <span className="rn-label" data-kind={row.kind}>{label(row.kind)}</span>
      <span>{label(original.role)} · 第 {original.turn} 轮</span>
      {!!later.length && <span className="rn-next">后续 · {[...new Set(later.map(e => label(e.rel)))].join(' · ')}</span>}
    </div>
    <h4><bdi>{row.title}</bdi></h4>
    <p dir="auto">{row.summary}</p>
    <button type="button" className="text-button" aria-expanded={open} onClick={() => toggle(!open)}>
      {open ? '收起依据 ↑' : '查看来源' + (count ? '与关联 · ' + count : '') + ' ↓'}
    </button>
    <Fold open={open}>
      <Evidence {...{row, page, index, later, onQuote}} active={active && open} />
    </Fold>
  </article>;
}

function Evidence({row, page, index, later, onQuote, active}: Reading & {row: Entry; index: Map<string,LinkRecord>; later: Link[]}) {
  const original = row.source;
  const outside = row.links.filter(edge => !index.has(edge.to));
  const related = original.excerpt?.trim() ? page.sources.filter(candidate =>
    candidate.role === original.role && candidate.turn === original.turn && candidate.text.includes(original.excerpt)) : [];
  const source = related.length === 1 ? related[0] : undefined;
  const full = source && source.text === original.excerpt;
  return <div className="rn-evidence">
      <Cite {...{page, row, onQuote}} />
      <div className="rn-line rn-hint">
        <span>{full ? kinds[source.kind] + '原文' : '原话短摘'} · {stamp(original.turnStartedAt)}</span>
        <CopyButton text={() => original.excerpt} label={full ? '复制整条原文' : '复制短摘'} />
      </div>
      <p className="rn-quote" dir="auto">{original.excerpt}</p>
      {source && !full && <Original row={source} keyword={original.excerpt.toLocaleLowerCase()} preview={false} />}
      <Edges edges={row.links.filter(edge => index.has(edge.to))} index={index} />
      {!!outside.length && <RelatedSummaries page={page} item={row} links={outside} active={active} />}
      <Edges edges={later} index={index} later />
    </div>;
}

function sourceGroups(rows: PrivateMessage[]) {
  const messages = rows.filter(row => row.kind === 'message');
  const author = (role: string) => messages.some(row => row.role !== role)
    ? messages.filter(row => row.role === role) : [];
  const options = [
    {name:'对话', rows:messages},
    {name:'用户', rows:author('user')},
    {name:'助手', rows:author('assistant')},
    {name:'附加材料', rows:rows.filter(row => row.kind === 'attachment')},
    {name:'过程', rows:rows.filter(row => row.kind === 'progress')},
  ].filter(option => option.rows.length);
  if (options.length > 1 && messages.length !== rows.length) options.push({name:'全部', rows});
  return options;
}

export default function PrivateMaterials({keyword,...reading}: Reading & {keyword: string}) {
  const {page} = reading;
  const index = useMemo(() => indexEntries(page.items), [page.items]);
  // 首次浏览无需复制整批文本。只有开始搜索后才在本节点建立小写索引。
  const searching = !!keyword;
  const terms = useMemo(() => searching ? {
    entries: page.items.map(item => [item.title,item.summary,item.source.excerpt,item.id,
      label(item.kind),label(item.source.role),'第 ' + item.source.turn + ' 轮'].join('\n').toLocaleLowerCase()),
    sources: page.sources.map(item => [item.text,label(item.role),kinds[item.kind],
      '第 ' + item.turn + ' 轮'].join('\n').toLocaleLowerCase()),
  } : undefined, [page,searching]);
  const match = useMemo(() => materialQuery(keyword), [keyword]);
  const { entries, sources } = useMemo(() => ({
    entries: terms ? page.items.filter((_,i) => match(terms.entries[i])) : page.items,
    sources: terms ? page.sources.filter((_,i) => match(terms.sources[i])) : page.sources,
  }), [page,terms,match]);

  const tabs = ([['entries','研究记录',entries.length],['sources','原始消息',sources.length]] as const)
    .filter(([id]) => id === 'entries' ? page.items.length : page.sources.length);
  const only = tabs.length === 1 ? tabs[0] : undefined;
  const [chosen, select] = useState<Scope>();
  // 只命中记录时临时展示，保留手选分类。用户已选记录时不自动打开原文。
  const initial = !entries.length && sources.length ? 'sources' : 'entries';
  const tab = only?.[0] ?? (entries.length && !sources.length ? 'entries' : chosen ?? initial);
  const [rule, filter] = useState('');
  const [choice, specify] = useState('');
  const groups = useMemo(() => tab === 'sources' ? sourceGroups(sources) : [], [tab, sources]);
  const scope = groups.find(g => g.name === (choice || (keyword && '全部'))) ?? groups[0];
  const choices = useMemo(() => [...new Set(page.items.map(r => r.kind))], [page.items]);
  const key = JSON.stringify([keyword, rule, tab, scope?.name]);
  const [view, change] = useState({key,n:pageSize});
  const n = view.key === key ? view.n : pageSize;
  const rows = tab === 'entries' ? (rule ? entries.filter(row => row.kind === rule) : entries) : scope?.rows ?? [];
  return <section className="rn-materials" aria-label="研究记录和原始消息">
    <div className="rn-line">
      {only ? <span>{only[1]} <small>{only[2]}</small></span> :
        <Rail role="group" aria-label="切换阅读内容" className="rn-tabs">
          {tabs.map(([id,text,total]) =>
            <button key={id} type="button" aria-pressed={tab===id} disabled={!total} onClick={() => select(id)}>
              {text} <small>{total}</small>
            </button>)}
        </Rail>}
      {tab==='entries' && choices.length > 1 && <select aria-label="筛选资料类型" value={rule} onChange={event => filter(event.target.value)}>
        <option value="">全部类型</option>
        {choices.map(tag => <option key={tag} value={tag}>{label(tag)}</option>)}
      </select>}
    </div>
    {tab==='sources' && groups.length > 1 && <Rail role="group" className="rn-tabs rn-groups" aria-label="筛选原始消息">
      {groups.map(option => <button type="button" key={option.name} aria-pressed={scope===option}
        onClick={() => specify(option.name)}>{option.name} <small>{option.rows.length}</small></button>)}
    </Rail>}
    <div className="rn-results" key={tab}>
      {!rows.length && <p className="rn-hint">当前范围没有匹配内容。{entries.length ? '可以调整资料类型。'
        : !!sources.length && `「原始消息」中有 ${sources.length} 条匹配。`}</p>}
      {rows.slice(0,n).map(row => 'source' in row ?
        <RecordRow key={row.id} row={row} index={index} {...reading} /> :
        <Original key={row.key} row={row} keyword={keyword} />)}
      {rows.length > n && <button type="button" className="button secondary full-width"
        onClick={() => change({key,n:n+pageSize})}>继续查看 · 还有 {rows.length-n} 条</button>}
    </div>
  </section>;
}
