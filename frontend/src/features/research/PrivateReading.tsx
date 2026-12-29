import { lazy, memo, Suspense, useDeferredValue, useMemo, useRef, useState } from 'react';
import { ErrorBoundary } from '../../shared/ErrorBoundary';
import type { Entry, PrivateNode } from '../../shared/api/research';
import type { ConversationNode } from '../../shared/types';
import { materialQuery } from './materialSearch';
import './private-node.css';

const Materials = lazy(() => import('./PrivateMaterials'));
export type QuoteSummary = (page: PrivateNode, entry: Entry) => boolean;

interface Props {
  page: PrivateNode;
  nodes: Record<string, ConversationNode>;
  onNavigate: (nodeId: string) => void;
  onQuote?: QuoteSummary;
  active: boolean;
}

function Opening() {
  return <div className="rn-opening" role="status" aria-label="正在读取本机资料"><i /><i /><i /></div>;
}

export const PrivateReading = memo(function PrivateReading({page, ...props}: Omit<Props, 'page'> & {page?: PrivateNode}) {
  return <section className="rn-reader" hidden={!props.active} aria-label="本节点研究资料">
    <ErrorBoundary fallback={<div className="panel-state" role="alert">这份资料暂时无法显示。可在「外部资料」中核对来源。</div>}>
      <div className="rn-body">
        {page ? <Reader {...props} page={page} /> : <Opening />}
      </div>
    </ErrorBoundary>
  </section>;
});

function Reader({page, nodes, onNavigate, onQuote, active}: Props) {
  const field = useRef<HTMLInputElement>(null);
  const [query, find] = useState('');
  const [full, reveal] = useState(false);
  const word = useDeferredValue(query.trim().toLocaleLowerCase());
  const matches = useMemo(() => materialQuery(word), [word]);
  const root = page.rootId === page.nodeId;
  const all = root && page.items.length === page.itemCount && page.sources.length === page.sourceCount;
  const children = useMemo(() => page.children.filter(child => {
    const node = nodes[child.id];
    return node?.regionId === page.regionId && node.parentId === page.nodeId &&
      (!word || matches([child.title, child.summary, node.title].join('\n').toLocaleLowerCase()));
  }), [page, nodes, word, matches]);
  const [count, expand] = useState(10);
  const search = (value: string) => { find(value); expand(10); };
  const hasSources = page.items.length + page.sources.length > 0;
  const title = nodes[page.nodeId]?.title;
  const introduction = page.summary.trim();
  return <>
    {root && <p className="rn-hint">全区 · {page.nodeCount} 个节点 · {page.itemCount} 条记录 · {page.sourceCount} 份原文</p>}
    {introduction && introduction !== title && introduction !== page.title && <p className="rn-intro" dir="auto">
      {!full && introduction.length > 260 ? introduction.slice(0,260) + '…' : introduction}
      {introduction.length > 260 && <button type="button" className="text-button" aria-expanded={full}
        onClick={() => reveal(!full)}>{full ? '收起摘要' : '展开摘要'}</button>}
    </p>}
    {(hasSources || page.children.length > 4) && <div className="rn-search">
      <input ref={field} type="search" aria-label="搜索本节点资料" autoComplete="off" spellCheck={false}
        autoCapitalize="off" autoCorrect="off" maxLength={160}
        placeholder={all ? '搜索全区资料和原话，空格分隔多个词' : '搜索本节点资料，空格分隔多个词'}
        value={query} onChange={event => search(event.target.value)} />
      {query && <button className="text-button" type="button" onClick={() => {
        search('');
        field.current?.focus({ preventScroll: true });
      }}>清空</button>}
    </div>}
    {!!children.length && <nav aria-label="子专题目录" className="rn-contents">
      <h3>子专题 <small>{children.length}</small></h3>
      <div className="rn-grid">{children.slice(0,count).map((child, i) => {
        const name = nodes[child.id]?.title ?? child.title;
        return <button key={child.id} type="button" onClick={() => {
          const target = nodes[child.id];
          if (target?.regionId === page.regionId && target.parentId === page.nodeId) onNavigate(child.id);
        }}>
          <span className="rn-index">{String(i+1).padStart(2,'0')}</span>
          <span><bdi>{name}</bdi>
            {child.summary && child.summary !== name && <small dir="auto">{child.summary}</small>}
          </span>
          <span aria-hidden="true" className="rn-go">→</span>
        </button>;
      })}</div>
      {children.length > count && <button type="button" className="text-button" onClick={() => expand(value => value + 10)}>
        更多专题 · 还有 {children.length-count} 个
      </button>}
    </nav>}
    {hasSources ? <Suspense fallback={<Opening />}>
      <Materials page={page} keyword={word} onQuote={onQuote} active={active} />
    </Suspense> : !children.length && <p className="rn-hint">{word ? '本节点没有匹配的专题。' : '本节点暂时没有原始材料。'}</p>}
  </>;
}
