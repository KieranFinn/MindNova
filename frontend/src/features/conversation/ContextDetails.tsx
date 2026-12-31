import { LazyDetails } from '../../shared/Fold';
import { useEffect, useState, type ReactNode } from 'react';
import { getReceipt } from '../../shared/api';
import { useRead } from '../../shared/useRead';
import { useModelRevision } from '../../shared/modelRevision';
import { omitContext, restoreSelection, selection } from '../../shared/studySelection';
import type { ContextAudit, ContextEstimate, ContextSource, ContextTrace, EvidenceSpan, Message, ReceiptExcerpt } from '../../shared/types';
import { amount, receiptText } from './receipt';

const labels = {
  turn: '问答', study: '学习记录', card: '历史摘录', opening: '融合开头',
  reference: '历史手动参考', excerpt: '原句摘录', figure: '指定图示',
};

function describe(item: ContextSource, node = '') {
  const position = item.seq ? [node, '#' + item.seq].filter(Boolean).join(' ') + ' · ' : '';
  return position + labels[item.kind] + (item.compact ? '（代码已省略）' : '');
}

function Cost({ audit }: { audit: ContextAudit }) {
  const checkpoint = audit.localHits + audit.localMisses;
  return <div className="audit-cost">
    <span>{audit.receiver} · 配置版本 {audit.modelVersion}</span>
    <span>本机准备 {audit.prepareMs} ms{checkpoint ? ' · 原句位置命中 ' + audit.localHits + ' / ' + checkpoint : ''}
      {' · 摘要调用 '}{audit.summaryCalls} 次</span>
    {audit.firstTokenMs !== undefined && <span>首字 {audit.firstTokenMs} ms
      {audit.modelWaitMs !== undefined && ' · 其中模型等待 ' + audit.modelWaitMs + ' ms'}
      {audit.elapsedMs !== undefined && ' · 全程 ' + audit.elapsedMs + ' ms'}</span>}
    {audit.chatCalls !== undefined && <span>聊天请求 {audit.chatCalls} 次 · {audit.strategy}</span>}
    {!!audit.protocolTokens && <span>输入估算已含图示与格式说明约 {amount(audit.protocolTokens)} token</span>}
    {(audit.outputEstimate !== undefined || !!audit.outputLimit) && <span>
      {audit.outputEstimate !== undefined && '输出估算约 ' + amount(audit.outputEstimate) + ' token'}
      {audit.outputLimit && '  输出上限 ' + amount(audit.outputLimit) + ' token'}（与输入预算分开）
    </span>}
    {!!audit.filteredTurns && <span>因范围、授权或话题筛选，跳过 {audit.filteredTurns} 轮</span>}
    <span>数字用于核对发送范围与时间，实际计费以服务商为准。</span>
  </div>;
}

interface PreviewProps {
  nodeId: string;
  estimate: ContextEstimate;
  onNavigate: (node: string, message?: string) => void;
}

export function ContextDetails({ nodeId, estimate, onNavigate }: PreviewProps) {
  const [limit, setLimit] = useState(12);
  const { omitSources, omitContext: omitted } = selection(nodeId);
  const { audit, parts } = estimate;
  if (!audit) return null;
  const names = new Map(parts.filter(p => p.nodeId).map(p => [p.nodeId, p.title]));
  const items = audit.items.filter(item => item.messageId && item.nodeId && item.kind !== 'figure');
  return <section className="audit-panel">
    {!!(omitSources.length || omitted.length) && <div className="audit-row">
      <span>本次已排除 {omitSources.length} 个来源、{omitted.length} 个单项</span>
      <button type="button" className="text-button" onClick={() => restoreSelection(nodeId, 'context')}>恢复本次来源与单项</button>
    </div>}
    <details>
      <summary>{items.length ? '来源与排除' : '接收方'} · {audit.receiver}</summary>
      {items.length > 0 && <div>排除来源会一并跳过该轮、学习记录和可追溯的衍生回答。已在本次问题中写下的文字仍会发送。</div>}
      {items.slice(0, limit).map((item, i) => {
        const key = item.kind === 'study' || item.kind === 'card' ? undefined : 'turn:' + item.messageId;
        return <div className="audit-row" key={item.messageId + ':' + i}>
          <button type="button" className="text-button" onClick={() => onNavigate(item.nodeId!, item.messageId)}>
            {describe(item, names.get(item.nodeId!))} ↗
          </button>
          {key && <button type="button" className="text-button" disabled={omitted.length >= 256}
            onClick={() => omitContext(nodeId, key)}>只排除原文与摘录</button>}
          <button type="button" className="text-button" disabled={omitSources.length >= 256}
            onClick={() => omitContext(nodeId, item.messageId!, true)}>排除来源</button>
        </div>;
      })}
      {items.length > limit && <button className="text-button" type="button" onClick={() => setLimit(limit + 24)}>再看一些</button>}
    </details>
  </section>;
}

interface ReceiptProps {
  trace: ContextTrace;
  message: Message;
  onNavigate: (node: string, message?: string, quote?: string, span?: EvidenceSpan) => void;
}

function entryLabel(entry: ReceiptExcerpt) {
  if (entry.kind === 'question') return '本次提问';
  const side = entry.role === 'user' ? '提问' : '回答';
  const kind = entry.kind === 'turn' ? side : entry.kind === 'excerpt' ? side + '摘录' : labels[entry.kind];
  return [kind, entry.seq && '#' + entry.seq].filter(Boolean).join(' · ');
}

// 按节点编号而非标题归类。同名分支分别保留，当前问题和融合开头独立呈现。
function sources(entries: ReceiptExcerpt[], here: string) {
  const groups = new Map<string, { title: string; items: ReceiptExcerpt[] }>();
  for (const entry of entries) {
    const separate = entry.kind === 'question' || entry.kind === 'opening';
    const key = (separate ? entry.kind : 'node') + ':' + entry.nodeId;
    const title = separate ? entryLabel(entry) : entry.nodeId === here ? '本节点' : entry.title || '来源节点';
    const group = groups.get(key) ?? { title, items: [] };
    group.items.push(entry);
    groups.set(key, group);
  }
  return groups;
}

function Quote({ entry, onNavigate }: { entry: ReceiptExcerpt; onNavigate: ReceiptProps['onNavigate'] }) {
  const { nodeId, messageId, quote, revision, start, end } = entry;
  const span = revision && start !== null && end !== null ? { revision, start, end } : undefined;
  return <button type="button" className="audit-quote"
    onClick={() => onNavigate(nodeId, messageId ?? 'merge-opening', span ? quote : undefined, span)}>
    {quote && <span>{quote}{entry.shortened && '…'}</span>}
    <span>定位原文 ↗</span>
  </button>;
}

function Submitted({ trace, message, onNavigate }: ReceiptProps) {
  const [changes, refresh] = useState(0);
  const model = useModelRevision();
  useEffect(() => {
    const invalidate = () => refresh(n => n + 1);
    window.addEventListener('mindnova:study', invalidate);
    return () => window.removeEventListener('mindnova:study', invalidate);
  }, []);
  const { data, error, retry } = useRead([message.nodeId, message.id, message.revision, model, changes],
    signal => getReceipt(message.nodeId, message.id, signal), '暂时读不到这次发送的资料。');
  if (error) return <div role="alert">{error}<button type="button" className="text-button" onClick={retry}>重新核对</button></div>;
  if (!data) return <div role="status">正在核对原文…</div>;
  return <>
    {Array.from(sources(data.entries, message.nodeId), ([key, { title, items }]) => {
      const one = items.length === 1;
      const first = entryLabel(items[0]);
      const label = !one ? title + ' · ' + items.length + ' 条' : title === first ? title : title + ' · ' + first;
      return <LazyDetails key={key} title={label} className="audit-source" release>
        {() => one ? <Quote entry={items[0]} onNavigate={onNavigate} /> : items.map((entry, index) =>
          <LazyDetails key={index} title={entryLabel(entry)} className="audit-item" release>
            {() => <Quote entry={entry} onNavigate={onNavigate} />}
          </LazyDetails>)}
      </LazyDetails>;
    })}
    {!!trace.referenceIds?.length && <p>历史参考仅授权当次使用，这里不重新读取。</p>}
    {!!data.unavailable && <p>{data.unavailable} 项来源已变化或无法核对，已略去。</p>}
  </>;
}

export function ContextReceipt({ lead, ...props }: ReceiptProps & { lead?: ReactNode }) {
  const { trace } = props;
  const { audit } = trace;
  if (!audit) return <p className="receipt">{receiptText(trace)}</p>;
  const label = receiptText(trace);
  const title = lead ? <>{lead}<span className="receipt-toggle">
    {!!trace.studySeqs?.length && '含学习记录 · '}{!!trace.shortened?.length && '部分节选 · '}依据
  </span></> : label;
  return <LazyDetails className="receipt audit-receipt" title={title} release>
    {() => <div className="audit-panel">
      {lead && <p>{label}</p>}
      <Submitted {...props} />
      <details className="audit-diagnostics">
        <summary>诊断</summary>
        {trace.used != null && trace.limit && <div>输入估算 {amount(trace.used)} / {amount(trace.limit)} token</div>}
        <Cost audit={audit} />
        {audit.items.map((item, index) => <div key={index}>
          {describe(item)}{(item.cardVersion ?? item.figureVersion) && ' v' + (item.cardVersion ?? item.figureVersion)}
          {item.revision && ' · 修订 ' + item.revision.slice(0, 8)}
          {item.ranges?.map(([seq, start, end]) => ' · #' + seq + ' 第 ' + (start + 1) + '–' + end + ' 字')}
        </div>)}
      </details>
    </div>}
  </LazyDetails>;
}
