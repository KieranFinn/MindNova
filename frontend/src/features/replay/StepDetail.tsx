import { readEffect } from '../../shared/useRead';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError, errorText, getMessages } from '../../shared/api';
import { Thinking } from '../../shared/Thinking';
import type { Asked, Message, TimelineStep } from '../../shared/types';
import { Markdown } from '../conversation/Markdown';
import { StudyDetail, type Activity } from './StudyDetail';
import { RecordedDiagram } from '../diagrams/DiagramReader';
import { askedBy, splitOwners, type Frame } from './frames';

type Loaded = Map<string, Message> | 'gone' | { error: string };

interface StepDetailProps {
  playing: boolean;
  activity?: Activity;
  onSeek?: (index: number) => void;
  regionId: string;
  frames: Frame[];
  index: number;
  /** 点了图上哪个节点；没点就说这一步。 */
  pickedId: string | null;
  onBack: () => void;
  /** 回到这段对话。区域里已经没有这个节点时不给。 */
  onOpen?: (nodeId: string, messageId?: string) => void;
}

/** 同一节点的连续步骤共用一次索引。跨区卸载，快速拖动不排队读整段历史。 */
function useOriginals(regionId: string, ids: string[]) {
  const key = ids.length ? JSON.stringify([...new Set(ids)]) : null;
  const [cache, set] = useState(() => new Map<string, Loaded>());
  const known = key ? cache.get(key) : undefined;
  useEffect(() => {
    if (!key || known) return;
    const keep = (value: Loaded) => {
      set(old => {
        const next = new Map(old);
        if (next.size >= 6) next.delete(next.keys().next().value!);
        return next.set(key, value);
      });
    };
    return readEffect(async signal => {
      const messages = new Map<string, Message>();
      let found = false;
      for (const nodeId of JSON.parse(key) as string[]) {
        try {
          const rows = await getMessages(nodeId, regionId, signal);
          found = true;
          for (const row of rows) messages.set(row.id, row);
        } catch (error) {
          // 分出的节点已删除时，原节点仍可读。
          if (!(error instanceof ApiError && error.status === 404)) throw error;
        }
      }
      return found ? messages : 'gone' as const;
    }, keep, error => keep({ error: errorText(error, '原文读取失败') }));
  }, [regionId, key, known]);
  const retry = () => {
    if (!key) return;
    const next = new Map(cache);
    next.delete(key);
    set(next);
  };
  return { originals: known, retry };
}

/** 这一步的原文在哪个节点里。 */
function sourceNode(step: TimelineStep): string | null {
  if (step.kind === 'ask' || step.kind === 'sent' || step.kind === 'capsule') return step.nodeId;
  return (step.kind === 'branch' || step.kind === 'extend') && step.data.fork ? step.data.parent : null;
}

export function StepDetail({ regionId, frames, index, pickedId, onBack, onOpen, activity, onSeek, playing }: StepDetailProps) {
  const { step, headline, nodes } = frames[index];
  const picked = pickedId ? nodes[pickedId] : undefined;
  const source = picked ? picked.id : sourceNode(step);
  // 旧编号仍然存在，不代表旧区域仍能打开这段对话。再次收纳也不能重开此前的原文。
  const lastReturn = useMemo(() => {
    const latest = new Map<string, number>();
    frames.forEach(({ step: item }, i) => {
      if (item.kind === 'capsule_return') latest.set(item.nodeId, i);
    });
    return latest;
  }, [frames]);
  const withdrawn = (!picked && (step.kind === 'ask' || step.kind === 'sent') && step.data.withdrawn)
    || (source && (lastReturn.get(source) ?? -1) > index);
  const owners = useMemo(() => splitOwners(frames), [frames]);
  const asked = useMemo(() => picked ? askedBy(frames, index, picked.id) : [], [frames, index, picked]);
  const items = picked ? asked : step.kind === 'capsule' ? step.data.asked
    : step.kind === 'ask' || step.kind === 'sent' ? [step.data] : [];
  const ids = !source || withdrawn ? [] : items.length ? items.map(q => owners.get(q.question) ?? source) : [source];
  const { originals, retry } = useOriginals(regionId, ids);

  const original = (show: (messages: Map<string, Message>) => ReactNode) => {
    if (withdrawn) return <p className="empty-note">这条胶囊后来已撤回，原区域只保留标题。</p>;
    if (!originals) return <Thinking label="正在读取原文…" late />;
    if (originals === 'gone') return <p className="empty-note">这段对话后来删掉了，只留下了这一步。</p>;
    if ('error' in originals) return <p className="error-text">{originals.error}
      <button className="text-button" onClick={retry}>重试</button></p>;
    return show(originals);
  };

  if (picked) {
    return (
      <section key={picked.id} className="replay-detail" aria-label="当时的对话">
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
    : step.kind === 'ask' ? { nodeId: owners.get(step.data.question) ?? step.nodeId, messageId: step.data.answer ?? step.data.question } : null;
  const present = originals instanceof Map && target && originals.has(target.messageId);

  return (
    <section key={step.seq} className="replay-detail" aria-label="这一步" aria-live={playing ? 'off' : 'polite'}>
      <h3>{headline}
        {step.inferred && <span className="status-badge" title="那时还没有演化记录，时间和顺序可能有出入">推算</span>}
      </h3>
      {!withdrawn && step.kind === 'ask' && step.data.inspiration && <div className="card-tools">
        <span className="muted">{step.data.inspiration.edited ? '由灵感改写后追问' : '从灵感追问'}</span>
        {onSeek && step.data.inspiration.refs.map(seq => {
          const at = frames.findIndex(f => f.step.seq === seq);
          if (at < 0 || at >= index || frames[at].step.kind !== 'study' || frames[at].step.nodeId !== step.nodeId) return null;
          return <button className="citation" key={seq} onClick={() => onSeek(at)}>回到第 {at + 1} 步</button>;
        })}
      </div>}
      {step.kind === 'study' && <StudyDetail activity={activity} onOpen={onOpen} nodeId={step.nodeId} />}
      {step.kind === 'sent' && original(messages => {
        const question = messages.get(step.data.question);
        return question ? <Markdown text={question.content} keepLineBreaks /> : <p className="muted">提问已不可用。</p>;
      })}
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
            <div className="replay-answer"><Markdown text={answer.content} /></div>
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
      <div className="replay-question"><Markdown text={question.content} keepLineBreaks /></div>
      {answer && !replaced && <div className="replay-answer"><Markdown text={answer.content} /></div>}
      {asked.status !== 'completed' && (
        <p className="muted">{replaced ? '当时停在了半截，后来重新生成了。' : answer ? '回答停在了这里。' : '当时没有得到回答。'}</p>
      )}
    </>
  );
}
