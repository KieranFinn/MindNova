import { useEffect, useState, type ReactNode } from 'react';
import { ApiError, errorText, getMessages } from '../../shared/api';
import { clockTime, dayLabel } from '../../shared/time';
import type { Asked, Message, TimelineStep } from '../../shared/types';
import { HtmlContent } from '../interactive/html/HtmlContent';
import { RecordedDiagram } from '../diagrams/DiagramReader';
import { askedBy, type Frame } from './frames';

type Loaded = Message[] | 'gone' | { error: string };

interface StepDetailProps {
  regionId: string;
  frames: Frame[];
  index: number;
  /** 点了图上哪个节点；没点就说这一步。 */
  pickedId: string | null;
  onBack: () => void;
  /** 回到这段对话。区域里已经没有这个节点时不给。 */
  onOpen?: (nodeId: string, messageId?: string) => void;
}

/** 原文只在对话里存一份，用到哪个节点才去读，读过的留着。 */
function useOriginals(regionId: string, nodeId: string | null): Loaded | undefined {
  const [loaded, setLoaded] = useState<Record<string, Loaded>>({});
  const known = nodeId ? loaded[nodeId] : undefined;
  useEffect(() => {
    if (!nodeId || known) return;
    let active = true;
    const keep = (value: Loaded) => { if (active) setLoaded((current) => ({ ...current, [nodeId]: value })); };
    getMessages(nodeId, regionId).then(keep, (error) => {
      keep(error instanceof ApiError && error.status === 404 ? 'gone' : { error: errorText(error, '原文读取失败') });
    });
    return () => { active = false; };
  }, [regionId, nodeId, known]);
  return known;
}

/** 这一步的原文在哪个节点里。 */
function sourceNode(step: TimelineStep): string | null {
  if (step.kind === 'ask' || step.kind === 'capsule') return step.nodeId;
  return (step.kind === 'branch' || step.kind === 'extend') && step.data.fork ? step.data.parent : null;
}

export function StepDetail({ regionId, frames, index, pickedId, onBack, onOpen }: StepDetailProps) {
  const { step, headline, nodes } = frames[index];
  const picked = pickedId ? nodes[pickedId] : undefined;
  const source = picked ? picked.id : sourceNode(step);
  // 旧编号仍然存在，不代表旧区域仍能打开这段对话。再次收纳也不能重开此前的原文。
  const withdrawn = source && frames.some(({ step: later }, position) => (
    position > index && later.kind === 'capsule_return' && later.nodeId === source
  ));
  const originals = useOriginals(regionId, withdrawn ? null : source);

  const original = (show: (messages: Map<string, Message>) => ReactNode) => {
    if (withdrawn) return <p className="empty-note">这条胶囊后来已撤回，原区域只保留标题。</p>;
    if (!originals) return <p className="muted">正在读取原文…</p>;
    if (originals === 'gone') return <p className="empty-note">这段对话后来删掉了，只留下了这一步。</p>;
    if ('error' in originals) return <p className="error-text">{originals.error}</p>;
    return show(new Map(originals.map((message) => [message.id, message])));
  };

  if (picked) {
    const asked = askedBy(frames, index, picked.id);
    return (
      <section className="replay-detail" aria-label="当时的对话">
        <button className="text-button replay-back" onClick={onBack}>‹ 回到这一步</button>
        <h3>{picked.title}</h3>
        {!withdrawn && <p className="muted">走到第 {index + 1} 步时，这里{asked.length ? `问过 ${asked.length} 次` : '还没有聊过'}。</p>}
        {(withdrawn || asked.length > 0) && original((messages) => asked.map((item) => <Round key={item.question} asked={item} messages={messages} />))}
        {!withdrawn && onOpen && <button className="button secondary" onClick={() => onOpen(picked.id)}>去现在的对话</button>}
      </section>
    );
  }

  const target = (step.kind === 'branch' || step.kind === 'extend') && step.data.fork
    ? { nodeId: step.data.parent, messageId: step.data.fork }
    : step.kind === 'ask' ? { nodeId: step.nodeId, messageId: step.data.answer ?? step.data.question } : null;
  const present = Array.isArray(originals) && target && originals.some((message) => message.id === target.messageId);

  return (
    <section className="replay-detail" aria-label="这一步" aria-live="polite">
      <p className="muted">
        第 {index + 1} 步 · {dayLabel(step.at)} {clockTime(step.at)}
        {step.inferred && <span className="status-badge" title="那时还没有演化记录，这一步是按现有内容推算出来的，时间和顺序可能有出入">推算</span>}
      </p>
      <h3>{headline}</h3>
      {step.kind === 'diagram' && (
        <RecordedDiagram key={step.data.diagram} nodeId={step.nodeId} id={step.data.diagram} onOpen={onOpen} />
      )}
      {step.kind === 'ask' && original((messages) => <Round asked={step.data} messages={messages} />)}
      {step.kind === 'capsule' && (withdrawn || step.data.asked.length > 0) && original((messages) => (
        step.data.asked.map((item) => <Round key={item.question} asked={item} messages={messages} />)
      ))}
      {(step.kind === 'branch' || step.kind === 'extend') && step.data.fork && original((messages) => {
        const answer = messages.get(step.data.fork!);
        return answer ? (
          <>
            <p className="replay-label">从这句回答分出来</p>
            <div className="replay-answer"><HtmlContent text={answer.content} complete={answer.status === 'completed'} /></div>
          </>
        ) : <p className="empty-note">分叉的那句回答后来删掉了。</p>;
      })}
      {step.kind === 'merge' && nodes[step.nodeId] && <p>摘要在新节点的开头。两个来源从这一步起只能看，直到消解。</p>}
      {step.kind === 'abstract' && (
        <>
          <p>{step.data.reason}</p>
          {step.data.suggestions.length > 0 && (
            <p className="muted">同时建议了 {step.data.suggestions.length} 个待探索的方向：{step.data.suggestions.map((item) => item.title).join('、')}</p>
          )}
        </>
      )}
      {step.kind === 'knowledge' && (step.texts.length
        ? <ul>{step.texts.map((text) => <li key={text}>{text}</li>)}</ul>
        : <p className="empty-note">这些知识后来删掉了。</p>)}
      {step.kind === 'report' && step.texts.map((text) => <p key={text}>{text}</p>)}
      {present && onOpen && (
        <button className="button secondary" onClick={() => onOpen(target.nodeId, target.messageId)}>去这段对话</button>
      )}
    </section>
  );
}

function Round({ asked, messages }: { asked: Asked; messages: Map<string, Message> }) {
  const question = messages.get(asked.question);
  const answer = asked.answer ? messages.get(asked.answer) : undefined;
  if (!question) return <p className="empty-note">这段对话后来删掉了，只留下了这一步。</p>;
  // 停在半截、后来又重新生成的，半截已经被完整的盖掉，不能拿完整的冒充当时的样子
  const replaced = asked.status !== 'completed' && answer?.status === 'completed';
  return (
    <>
      <div className="replay-question"><HtmlContent text={question.content} complete={question.status === 'completed'} authored /></div>
      {answer && !replaced && <div className="replay-answer"><HtmlContent text={answer.content} complete={answer.status === 'completed'} /></div>}
      {asked.status !== 'completed' && (
        <p className="muted">{replaced ? '当时停在了半截，后来重新生成了。' : answer ? '回答停在了这里。' : '当时没有得到回答。'}</p>
      )}
    </>
  );
}
