import { LazyDetails } from '../../shared/Fold';
import { useState } from 'react';
import { omitContext, restoreSelection, selection } from '../../shared/studySelection';
import type { ContextAudit, ContextEstimate, ContextSource, ContextTrace } from '../../shared/types';
import { amount, receiptText } from './receipt';

const labels = {
  turn: '问答', study: '学习记录', card: '知识卡', opening: '融合开头',
  reference: '手动参考卡', excerpt: '原句摘录', figure: '指定图示',
};

function describe(item: ContextSource, node = '') {
  const version = item.cardVersion ?? item.figureVersion;
  const position = item.seq ? [node, '#' + item.seq].filter(Boolean).join(' ') + ' · ' : '';
  return position + labels[item.kind] + (version ? ' v' + version : '') + (item.compact ? '（代码已省略）' : '');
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
    {!!audit.protocolTokens && <span>输入估算已含图示与格式说明约 {amount(audit.protocolTokens)}</span>}
    {(audit.outputEstimate !== undefined || !!audit.outputLimit) && <span>
      {audit.outputEstimate !== undefined && '输出估算约 ' + amount(audit.outputEstimate)}
      {audit.outputLimit && '  输出上限 ' + amount(audit.outputLimit)}（与输入预算分开）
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
      <summary>{items.length ? '核对来源与排除范围' : '核对本次接收方与用量'} · {audit.receiver}</summary>
      {items.length > 0 && <div>排除来源会一并跳过该轮、卡片、学习记录和可追溯的衍生回答。已在本次问题中写下的文字仍会发送。</div>}
      {items.slice(0, limit).map((item, i) => {
        const key = item.kind === 'study' ? undefined : item.cardId ? 'card:' + item.cardId : 'turn:' + item.messageId;
        return <div className="audit-row" key={item.messageId + ':' + i}>
          <button type="button" className="text-button" onClick={() => onNavigate(item.nodeId!, item.messageId)}>
            {describe(item, names.get(item.nodeId!))} ↗
          </button>
          {key && <button type="button" className="text-button" disabled={omitted.length >= 256}
            onClick={() => omitContext(nodeId, key)}>{item.cardId ? '只排除这张卡' : '只排除原文与摘录'}</button>}
          <button type="button" className="text-button" disabled={omitSources.length >= 256}
            onClick={() => omitContext(nodeId, item.messageId!, true)}>排除来源</button>
        </div>;
      })}
      {items.length > limit && <button className="text-button" type="button" onClick={() => setLimit(limit + 24)}>再看一些</button>}
      <Cost audit={audit} />
    </details>
  </section>;
}

export function ContextReceipt({ trace }: { trace: ContextTrace }) {
  const { audit } = trace;
  if (!audit) return <p className="receipt">{receiptText(trace)}</p>;
  return <LazyDetails className="receipt audit-receipt" title={receiptText(trace)} release>
    {() => <div className="audit-panel">
      <Cost audit={audit} />
      <div>记录的是提交范围，无法判断模型实际采用了哪些内容。</div>
      {audit.items.map((item, index) => <div key={index}>
        {describe(item)}{item.revision && ' · 修订 ' + item.revision.slice(0, 8)}
        {item.ranges?.map(([seq, start, end]) => ' · #' + seq + ' 第 ' + (start + 1) + '–' + end + ' 字')}
      </div>)}
    </div>}
  </LazyDetails>;
}
