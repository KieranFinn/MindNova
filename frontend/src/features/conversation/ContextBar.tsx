import { useEffect, useState, type ReactNode } from 'react';
import { Fold } from '../../shared/Fold';
import type { ContextEstimate, Message } from '../../shared/types';
import { lastTiming, previewLine, scopeNotice } from './receipt';
import { ContextDetails } from './ContextDetails';
import { NodePreview } from './NodePreview';
import { useStudyPolicy, StudyDisclosure } from './StudyDisclosure';
import './nodePreview.css';

interface ContextBarProps {
  nodeId: string;
  studyRegion?: string;
  access?: ReactNode;
  estimate: ContextEstimate;
  messages: Message[];
  question: string;
  open: boolean;
  setOpen: (open:boolean) => void;
  onNavigate: (nodeId:string, messageId?:string) => void;
}

/** 数字条是本次输入的估算。旁边的时间始终来自本节点最近一轮完整回执。 */
export function ContextBar({ nodeId, studyRegion, access, estimate, messages, question, open, setOpen, onNavigate }: ContextBarProps) {
  const settings = useStudyPolicy(nodeId, studyRegion);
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
  const { used, limit, missing, preview, parts } = estimate;
  const { policy } = settings;
  const timing = lastTiming(messages,nodeId);
  const notice = scopeNotice(estimate) || (policy?.hasStudy && !policy.chat ? '学习记录仅本机' : '');
  const share = limit > 0 ? Math.max(0,Math.min(1, used / limit)) : 0;
  const usage = previewLine(estimate);
  const line = (
    <button type="button" className="context-line" aria-expanded={open} onClick={()=>setOpen(!open)}>
      <span className="context-meter" role="progressbar" aria-label="上下文预览，预计输入用量"
        aria-valuenow={Math.min(used,limit)} aria-valuemin={0} aria-valuemax={limit} aria-valuetext={usage+' token'}>
        <i aria-hidden="true" style={{transform:'scaleX('+share+')'}} />
        <span>{usage}</span>
      </span>
      {timing && <span className="context-timing">
        {timing.first && <span>上次首字 {timing.first}</span>}
        {timing.elapsed && <span>{timing.first ? '全程' : '上次全程'} {timing.elapsed}</span>}
      </span>}
      {notice && <span className="context-notice" role={missing ? 'status' : undefined}>{notice}</span>}
    </button>
  );
  return (
    <section className={`context-bar ${missing ? 'over' : ''}`} aria-label="这一问会带上什么">
      {delayed && policy?.chat && <div role="status">练习仍在保存，这一问已跳过学习记录。</div>}
      {access ? <div className="context-mode">{line}{access}</div> : line}
      <Fold open={open}>
        <div className="context-parts" key={nodeId}>
          {preview
            ? <NodePreview data={preview} timing={lastTiming(messages,nodeId,true)} estimate={estimate}
                nodeId={nodeId} question={question} onNavigate={onNavigate} />
            : <span role="status">正在读取节点内容…</span>}
          {(estimate.audit || policy?.hasStudy || policy?.chat) && <details className="node-section node-permissions">
            <summary>来源与权限<small>{estimate.audit?.receiver || policy?.receiver}</small></summary>
            <div>
              <ContextDetails estimate={estimate} nodeId={nodeId} onNavigate={onNavigate} />
              <StudyDisclosure settings={settings} nodeId={nodeId} part={parts.find(p=>p.kind==='study')} />
            </div>
          </details>}
        </div>
      </Fold>
    </section>
  );
}
