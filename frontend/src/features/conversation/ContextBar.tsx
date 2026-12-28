import { useEffect, useState } from 'react';
import { Fold } from '../../shared/Fold';
import { Hint } from '../../shared/Hint';
import type { ContextEstimate, ContextPart } from '../../shared/types';
import { amount, describeLoad } from './receipt';
import { ContextDetails } from './ContextDetails';
import { useStudyPolicy, StudyDisclosure } from './StudyDisclosure';

interface ContextBarProps {
  nodeId: string;
  studyRegion?: string;
  estimate: ContextEstimate;
  onNavigate: (nodeId: string, messageId?: string) => void;
}

/** 输入框上方的一行：这一问会带多少、放不放得下。点开看都带了什么。 */
export function ContextBar({ nodeId, studyRegion, estimate, onNavigate }: ContextBarProps) {
  const settings = useStudyPolicy(nodeId, studyRegion);
  const [open, setOpen] = useState(false);
  const [delayed, delay] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    delay(false);
    function notify(e: Event) {
      if ((e as CustomEvent).detail !== nodeId) return;
      delay(true);
      clearTimeout(timer);
      timer = setTimeout(() => delay(false), 6500);
    }
    window.addEventListener('mindnova:study-delay', notify);
    return () => { clearTimeout(timer); window.removeEventListener('mindnova:study-delay', notify); };
  }, [nodeId]);
  const { used, limit, missing, parts, audit } = estimate;
  const { policy } = settings;
  const available = !!(parts.length || audit?.omittedSources || audit?.omittedItems || policy?.hasStudy || policy?.chat);
  const share = Math.min(1, used / limit);
  return (
    <section className={`context-bar ${missing ? 'over' : ''}`} aria-label="这一问会带上什么">
      {delayed && policy?.chat && <div role="status">练习仍在保存，这一问已跳过学习记录。</div>}
      <button type="button" className="context-line" aria-expanded={available && open} disabled={!available}
        onClick={() => setOpen(value => !value)}>
        <span role={missing ? 'status' : undefined}>{describeLoad(estimate)}{policy?.hasStudy && !policy.chat && ' · 学习记录仅本机'}</span>
        <i aria-hidden="true"><b style={{ transform: `scaleX(${share})` }} /></i>
      </button>
      <Fold open={available && open}>
        <Breakdown nodeId={nodeId} estimate={estimate} settings={settings} onNavigate={onNavigate} />
      </Fold>
    </section>
  );
}

/** 收起时不解析来源或学习明细，折返时保留正在核对的位置。 */
function Breakdown({ nodeId, estimate, settings, onNavigate }: ContextBarProps & { settings: ReturnType<typeof useStudyPolicy> }) {
  const { parts, audit } = estimate;
  return <div className="context-parts">
    <ul>
      {parts.map(part => <li key={`${part.kind}${part.nodeId ?? ''}`} data-part={part.kind}>
        {label(part, !!audit, onNavigate)}
        <span>{part.kind === 'left_out' ? '不带' : `约 ${amount(part.tokens)}`}</span>
      </li>)}
    </ul>
    <ContextDetails estimate={estimate} nodeId={nodeId} onNavigate={onNavigate} />
    <StudyDisclosure settings={settings} nodeId={nodeId} part={parts.find(p => p.kind === 'study')} />
    <Hint id="context.what" className="panel-description">数字是估算，只为了看放不放得下。本次以发送时重新核对的可见材料为准。</Hint>
  </div>;
}

function label(part: ContextPart, audit: boolean, onNavigate: ContextBarProps['onNavigate']) {
  const { kind, title, count, nodeId } = part;
  switch (kind) {
    case 'question': return <span>这个问题</span>;
    case 'own': return <span>本节点的 {count} 条消息</span>;
    case 'knowledge': return <span>{count} 条相关知识</span>;
    case 'study': return <span>{count ? `${count} 条本分支学习记录` : '同号练习待确认'}</span>;
    case 'figure': return <span>{title}</span>;
    case 'reference': return <span>本轮参考「{title}」的 {count} 张知识卡</span>;
    case 'opening': return <span>「{title}」的融合摘要</span>;
    case 'summary': return audit ? <span>「{title}」原句摘录 {count} 处</span>
      : <span>「{title}」较早的 {count} 条，{part.ready ? '用写好的摘要' : '发送时先写成摘要'}</span>;
    case 'left_out': return audit ? <span>「{title}」有 {count} 条未带完整原文</span>
      : <span>「{title}」较早的 {count} 条，放不下</span>;
    case 'source': return (
      <button type="button" className="text-button branch-button" onClick={() => onNavigate(nodeId!, part.through ?? undefined)}>
        来源「{title}」的 {count} 条，到 #{part.seq} 为止 ↗
      </button>
    );
  }
}
