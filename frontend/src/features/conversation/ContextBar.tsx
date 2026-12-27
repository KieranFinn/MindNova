import { useState } from 'react';
import { Hint } from '../../shared/Hint';
import type { ContextEstimate, ContextPart } from '../../shared/types';
import { amount, describeLoad } from './receipt';

interface ContextBarProps {
  estimate: ContextEstimate;
  onNavigate: (nodeId: string, messageId?: string) => void;
}

/** 输入框上方的一行：这一问会带多少、放不放得下。点开看都带了什么。 */
export function ContextBar({ estimate, onNavigate }: ContextBarProps) {
  const [open, setOpen] = useState(false);
  const { used, limit, missing, parts } = estimate;
  const share = Math.min(1, used / limit);
  return (
    <section className={`context-bar ${missing ? 'over' : ''}`} aria-label="这一问会带上什么">
      <button type="button" className="context-line" aria-expanded={open} disabled={!parts.length} onClick={() => setOpen(!open)}>
        <span role={missing ? 'status' : undefined}>{describeLoad(estimate)}</span>
        <i aria-hidden="true"><b style={{ transform: `scaleX(${share})` }} /></i>
      </button>
      {open && parts.length > 0 && (
        <div className="context-parts">
          <ul>
            {parts.map((part) => (
              <li key={`${part.kind}${part.nodeId ?? ''}`} data-part={part.kind}>
                <Row part={part} onNavigate={onNavigate} />
                <span>{part.kind === 'left_out' ? '不带' : `约 ${amount(part.tokens)}`}</span>
              </li>
            ))}
          </ul>
          <Hint id="context.what" className="panel-description">数字是估算，只为了看放不放得下。这里没列出来的，模型看不到。</Hint>
        </div>
      )}
    </section>
  );
}

function Row({ part, onNavigate }: { part: ContextPart; onNavigate: ContextBarProps['onNavigate'] }) {
  const { kind, title, count, nodeId } = part;
  switch (kind) {
    case 'question': return <span>这个问题</span>;
    case 'own': return <span>本节点的 {count} 条消息</span>;
    case 'knowledge': return <span>{count} 条相关知识</span>;
    case 'figure': return <span>{title}</span>;
    case 'reference': return <span>本轮参考「{title}」的 {count} 张知识卡</span>;
    case 'opening': return <span>「{title}」的融合摘要</span>;
    case 'summary': return <span>「{title}」较早的 {count} 条，{part.ready ? '用写好的摘要' : '发送时先写成摘要'}</span>;
    case 'left_out': return <span>「{title}」较早的 {count} 条，放不下</span>;
    case 'source': return (
      <button type="button" className="text-button branch-button" onClick={() => onNavigate(nodeId!, part.through ?? undefined)}>
        来源「{title}」的 {count} 条，到 #{part.seq} 为止 ↗
      </button>
    );
  }
}
