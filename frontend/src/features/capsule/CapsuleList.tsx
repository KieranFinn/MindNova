import { useCallback, useRef, useState } from 'react';
import { errorText } from '../../shared/api';
import { isSubmitKey } from '../../shared/keyboard';
import { relativeTime } from '../../shared/time';
import type { ConversationNode } from '../../shared/types';
import { useFlip } from '../../shared/useFlip';
import { useFrozen } from '../../shared/useFrozen';
import { usePresence } from '../../shared/usePresence';
import { CapsuleMark } from './CapsuleMark';
import type { CapsuleDrag } from './useCapsuleDrag';

/** 和引擎里的 CAPSULE_LIMIT 是同一个数。 */
const LIMIT = 20;
const LEAVE_MS = 340;
const idOf = (capsule: ConversationNode) => capsule.id;

interface CapsuleListProps {
  capsules: ConversationNode[];
  activeNodeId: string | null;
  generating: Set<string>;
  drag: CapsuleDrag;
  onAsk: (question: string) => Promise<void>;
  onOpen: (capsuleId: string) => void;
  onDelete: (capsule: ConversationNode) => void;
}

/** 不属于任何区域的临时对话。想清楚了，拖进区域就变成一个节点。 */
export function CapsuleList({ capsules, activeNodeId, generating, drag, onAsk, onOpen, onDelete }: CapsuleListProps) {
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const list = useRef<HTMLUListElement | null>(null);
  // 手机上拖到一半列表重排，浏览器会把这次拖动取消掉
  const shown = usePresence(useFrozen(capsules, Boolean(drag.held)), idOf, LEAVE_MS);
  const full = capsules.length >= LIMIT;
  useFlip(list);
  const { guard } = drag;
  const attach = useCallback((element: HTMLUListElement | null) => {
    list.current = element;
    guard(element);
  }, [guard]);

  async function submit() {
    if (busy || !question.trim()) return;
    setBusy(true);
    setError('');
    try {
      await onAsk(question.trim());
      setQuestion('');
    } catch (cause) {
      setError(errorText(cause, '没记下来，请重试'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="capsule-section" aria-label="灵感胶囊">
      <div className="section-heading">
        <span>灵感胶囊 {capsules.length > 0 && <span className="count-badge" key={capsules.length}>{capsules.length}/{LIMIT}</span>}</span>
      </div>
      <div className="capsule-input" aria-busy={busy}>
        <CapsuleMark />
        <input
          aria-label="新的灵感"
          placeholder="冒出个念头，直接问"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (!isSubmitKey(event.nativeEvent)) return;
            event.preventDefault();
            void submit();
          }}
        />
        <button type="button" className="text-button" disabled={busy || !question.trim()} onClick={() => void submit()}>问</button>
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      {!capsules.length && <p className="empty-note">临时聊几句，不属于任何区域。想清楚了，再拖进区域变成节点。</p>}
      {full && <p className="empty-note">满了。再记一条，最下面那条就会消失。</p>}
      <ul className="capsule-list" ref={attach}>
        {shown.map(({ item: capsule, leaving, entering }, index) => {
          const held = drag.held?.capsule.id === capsule.id || drag.takenId === capsule.id;
          return (
            <li
              key={capsule.id}
              data-flip={capsule.id}
              className={[
                'capsule-row', capsule.id === activeNodeId && 'active', leaving && 'leaving', entering && 'entering', held && 'held',
                full && index === shown.length - 1 && 'last-in-line',
              ].filter(Boolean).join(' ')}
            >
              <button
                type="button"
                className="capsule"
                title={`${capsule.title}（可以拖进区域）`}
                disabled={leaving}
                onPointerDown={(event) => drag.grab(capsule, event)}
                onClick={() => { if (!drag.justDragged()) onOpen(capsule.id); }}
              >
                <CapsuleMark />
                <span className="capsule-title">{capsule.title}</span>
                {generating.has(capsule.id)
                  ? <span className="waiting capsule-time">回答中</span>
                  : <span className="capsule-time">{relativeTime(capsule.lastActiveAt ?? capsule.createdAt)}</span>}
              </button>
              <button type="button" className="tree-action delete" aria-label={`删除灵感胶囊 ${capsule.title}`} onClick={() => onDelete(capsule)}>×</button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
