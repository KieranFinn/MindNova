import { useLayoutEffect, useRef, useState } from 'react';
import { Hint, useTip } from '../../shared/Hint';
import { isSubmitKey } from '../../shared/keyboard';
import { onPhone } from '../../shared/shell';
import { relativeTime } from '../../shared/time';
import type { ConversationNode, ReferenceChoice, Region } from '../../shared/types';
import { useFlip } from '../../shared/useFlip';
import { useFrozen } from '../../shared/useFrozen';
import { rowMotion, usePresence } from '../../shared/usePresence';
import { CapsuleMark } from './CapsuleMark';
import { IdeaChip } from '../inspiration/Idea';
import type { Inspiration } from '../inspiration/useInspiration';
import { useReferencePicker } from './ReferencePicker';
import type { SpaceViewProps } from '../../app/useSpaceActions';

/** 和引擎里的 CAPSULE_LIMIT 是同一个数。 */
const LIMIT = 20;
const idOf = (capsule: ConversationNode) => capsule.id;

interface CapsuleListProps extends SpaceViewProps {
  regions: Region[];
  capsules: ConversationNode[];
  inspiration: Inspiration;
  waiting: boolean;
  retrySettings?: () => void;
  /** 返回有没有记成。 */
  onAsk: (question: string, picked?: ReferenceChoice) => Promise<boolean>;
  onOpen: (capsuleId: string) => void;
  onDelete: (capsule: ConversationNode) => void;
}

/** 不属于任何区域的临时对话。想清楚了，拖进区域就变成一个节点。 */
export function CapsuleList({ regions, capsules, activeNodeId, generating, drag, actions, inspiration, waiting, retrySettings, onAsk, onOpen, onDelete }: CapsuleListProps) {
  const [question, setQuestion] = useState('');
  const references = useReferencePicker(regions, question);
  // 拖动时只保留空白位置，既不挤动落点，也不把旧问题带到另一个区域。
  const offered = !question && inspiration.offer;
  const slot = useFrozen(!!offered, !!drag.held || !!actions.drag.held);
  const list = useRef<HTMLUListElement>(null);
  // 手机上拖到一半列表重排，浏览器会把这次拖动取消掉
  const shown = usePresence(useFrozen(capsules, Boolean(drag.held)), idOf);
  const full = capsules.length >= LIMIT;
  useFlip(list, shown);
  const { guard } = drag;
  useLayoutEffect(() => guard(list.current!), [guard]);
  const tip = useTip();

  async function submit() {
    const text = question.trim();
    if (waiting || !text || !references.ready()) return;
    references.clear();
    setQuestion('');
    // 没记成就把字还回来，除非人已经在写下一句
    if (!(await onAsk(text, references.selected))) setQuestion((current) => current || text);
  }

  return (
    <section ref={inspiration.rail} className="capsule-section" aria-label="灵感胶囊" data-space="capsules"
      data-receive={actions.drag.held?.over === 'capsules' || undefined}>
      <div className="section-heading">
        <span>灵感胶囊 {capsules.length > 0 && <span className="count-badge" key={capsules.length}>{capsules.length}/{LIMIT}</span>}</span>
        {references.trigger()}
      </div>
      {references.dialog}
      <div className="capsule-input">
        <CapsuleMark />
        <input
          aria-label="新的灵感"
          enterKeyHint={onPhone ? 'send' : undefined}
          disabled={waiting}
          placeholder={waiting ? (retrySettings ? '读不到模型设置' : '正在读取模型设置…') : '冒出个念头，直接问'}
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (!isSubmitKey(event.nativeEvent)) return;
            event.preventDefault();
            void submit();
          }}
        />
        {retrySettings
          ? <button type="button" className="text-button" aria-label="重新读取模型设置" onClick={retrySettings}>重试</button>
          : <button type="button" className="text-button" disabled={waiting || !question.trim()} onClick={() => void submit()}>问</button>}
      </div>
      {!capsules.length && !slot && <Hint id="capsule.what" className="empty-note">临时聊几句，不属于任何区域。想清楚了，再拖进区域变成节点。</Hint>}
      {full && <p className="empty-note">满了。再记一条，最下面那条就会消失。</p>}
      <ul className="capsule-list" ref={list}>
        {shown.map(({ item: capsule, leaving, enterBy }, index) => {
          const held = drag.held?.capsule.id === capsule.id || (leaving && drag.takenId === capsule.id);
          return (
            <li
              key={capsule.id}
              data-flip={capsule.id}
              className={[
                'capsule-row', capsule.id === activeNodeId && 'active', rowMotion(leaving, enterBy), held && 'held',
                full && index === shown.length - 1 && 'last-in-line',
              ].filter(Boolean).join(' ')}
            >
              <button
                type="button"
                className="capsule"
                title={`${capsule.title}${tip('（可以拖进区域）') ?? ''}`}
                disabled={leaving}
                onPointerDown={(event) => drag.grab(capsule, event)}
                onContextMenu={event => {
                  event.preventDefault();
                  actions.showMenu(capsule.id, { x: event.clientX, y: event.clientY });
                }}
                onClick={event => { if (!event.detail || !drag.justDragged()) onOpen(capsule.id); }}
              >
                <CapsuleMark />
                <span className="capsule-title">{capsule.title}</span>
                {generating.has(capsule.id)
                  ? <span className="waiting capsule-time">回答中</span>
                  : <span className="capsule-time">{relativeTime(capsule.lastActiveAt ?? capsule.createdAt)}</span>}
              </button>
              <button type="button" className="tree-action delete" disabled={leaving || held} aria-label={`删除灵感胶囊 ${capsule.title}`} onClick={() => onDelete(capsule)}>×</button>
            </li>
          );
        })}
      </ul>
      {slot && (offered ? <IdeaChip offer={offered} /> : <div className="idea-chip" hidden aria-hidden="true" />)}
    </section>
  );
}
