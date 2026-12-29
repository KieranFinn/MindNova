import { useTaskLabels } from '../analysis/BackgroundTasks';
import { useEffect, useId, useLayoutEffect, useMemo, useState } from 'react';
import { Hint, useTip } from '../../shared/Hint';
import { RECENT_COUNT } from '../../shared/capsule';
import { isSubmitKey } from '../../shared/keyboard';
import { onPhone } from '../../shared/shell';
import { relativeTime } from '../../shared/time';
import type { ConversationNode } from '../../shared/types';
import { useFlip } from '../../shared/useFlip';
import { useFrozen } from '../../shared/useFrozen';
import { useRovingList } from '../../shared/useRovingList';
import { SectionDivider, useListOpen } from '../../shared/SectionDivider';
import { rowMotion, usePresence } from '../../shared/usePresence';
import { EarlierCapsules } from './EarlierCapsules';
import { IdeaChip } from '../inspiration/Idea';
import type { Inspiration } from '../inspiration/useInspiration';
import type { SpaceViewProps } from '../../app/useSpaceActions';

const idOf = (capsule: ConversationNode) => capsule.id;

interface CapsuleListProps extends SpaceViewProps {
  capsules: ConversationNode[];
  inspiration: Inspiration;
  waiting: boolean;
  retrySettings?: () => void;
  /** 返回有没有记成。 */
  onAsk: (question: string) => Promise<boolean>;
  onRecall: (capsuleId: string) => Promise<void>;
  onOpen: (capsuleId: string) => void;
  onDelete: (capsule: ConversationNode) => void;
}

/** 胶囊永久保留。只限制左栏一次显示的数量，不在清单外预取旧对话。 */
export function CapsuleList({ capsules, activeNodeId, generating, drag, actions, inspiration, waiting, retrySettings, onAsk, onOpen, onDelete, onRecall }: CapsuleListProps) {
  const tasks = useTaskLabels();
  const [question, setQuestion] = useState('');
  const [expanded, setExpanded] = useListOpen('capsule');
  const [history, setHistory] = useState(false);
  const [receipt, setReceipt] = useState(0);
  useEffect(() => {
    if (!receipt) return;
    const timer = setTimeout(() => setReceipt(0), 4000);
    return () => clearTimeout(timer);
  }, [receipt]);
  const listId = useId();
  // 拖动时只保留空白位置，既不挤动落点，也不把旧问题带到另一个区域。
  const offered = !question && inspiration.offer;
  const slot = useFrozen(!!offered, !!drag.held || !!actions.drag.held);
  const list = useRovingList<HTMLUListElement>();
  // 手机上拖到一半列表重排，浏览器会把这次拖动取消掉
  const recent = useMemo(() => capsules.slice(0, RECENT_COUNT), [capsules]);
  const shown = usePresence(useFrozen(recent, Boolean(drag.held)), idOf);
  const earlier = capsules.length - recent.length;
  useFlip(list, shown);
  const { guard } = drag;
  useLayoutEffect(() => guard(list.current!), [guard]);
  const tip = useTip();

  async function submit() {
    const text = question.trim();
    if (waiting || !text) return;
    setExpanded(true);
    setQuestion('');
    // 没记成就把字还回来，除非人已经在写下一句
    if (!(await onAsk(text))) setQuestion((current) => current || text);
    else if (recent.length === RECENT_COUNT) setReceipt(count => count + 1);
  }

  return (<>
    <section ref={inspiration.rail} id="capsule-section" className="capsule-section" aria-label="灵感胶囊" data-space="capsules"
      data-receive={actions.drag.held?.over === 'capsules' || undefined}>
      <div className="capsule-input">
        <button type="button" className="capsule-toggle" aria-expanded={expanded} aria-controls={listId}
          aria-label={expanded ? '收起灵感胶囊' : '展开灵感胶囊'} onClick={() => setExpanded(open => !open)}>
          <span aria-hidden="true">{expanded ? '▴' : '▾'}</span>
        </button>
        <input
          aria-label="新的灵感"
          enterKeyHint={onPhone ? 'send' : undefined}
          disabled={waiting}
          placeholder={waiting ? (retrySettings ? '读不到模型设置' : '正在读取模型设置…') : '灵感胶囊 · 直接问'}
          value={question}
          onFocus={() => setExpanded(true)}
          onClick={() => setExpanded(true)}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (!isSubmitKey(event.nativeEvent)) return;
            event.preventDefault();
            if (!event.repeat) void submit();
          }}
        />
        {retrySettings
          ? <button type="button" className="text-button" aria-label="重新读取模型设置" onClick={retrySettings}>重试</button>
          : <button type="button" className="text-button" disabled={waiting || !question.trim()} onClick={() => void submit()}>问</button>}
      </div>
      {expanded && <div className="capsule-toolbar">
        {earlier > 0
          ? <button type="button" className="capsule-earlier" aria-live="polite" aria-atomic="true"
              aria-label={`更早的灵感 · ${receipt ? '已保留 ' : ''}${earlier} 条`}
              onClick={() => { setReceipt(0); setHistory(true); }}>
              {receipt ? <><span>更早的</span>灵感已保留</> : <>更早的灵感<span> · {earlier}</span></>}
            </button>
          : <span>{recent.length ? `最近 ${recent.length} 条` : '灵感胶囊'}</span>}
      </div>}
      {expanded && !capsules.length && !slot && <Hint id="capsule.what" className="empty-note">灵感会保留在这里。拖进区域后，就能从这段对话分支。</Hint>}
      <ul id={listId} className="capsule-list" aria-label="最近的灵感" hidden={!expanded} ref={list}>
        {shown.map(({ item: capsule, leaving, enterBy }) => {
          const held = drag.held?.capsule.id === capsule.id || (leaving && drag.takenId === capsule.id);
          return (
            <li
              key={capsule.id}
              data-roving-item
              data-selected={capsule.id === activeNodeId}
              aria-hidden={leaving || undefined}
              data-flip={capsule.id}
              className={[
                'capsule-row', capsule.id === activeNodeId && 'active', rowMotion(leaving, enterBy), held && 'held',
              ].filter(Boolean).join(' ')}
            >
              <button
                type="button"
                className="capsule"
                data-roving-primary
                title={`${capsule.title}${tip('（可以拖进区域）') ?? ''}`}
                disabled={leaving}
                onPointerDown={(event) => drag.grab(capsule, event)}
                onContextMenu={event => {
                  event.preventDefault();
                  actions.showMenu(capsule.id, { x: event.clientX, y: event.clientY });
                }}
                onClick={event => { if (!event.detail || !drag.justDragged()) onOpen(capsule.id); }}
              >
                <span className="capsule-title">{capsule.title}</span>
                {generating.has(capsule.id)
                  ? <span className="waiting capsule-time">回答中</span>
                  : tasks.has(capsule.id) ? <span className="capsule-time">{tasks.get(capsule.id)}</span>
                  : <span className="capsule-time">{relativeTime(capsule.lastActiveAt ?? capsule.createdAt)}</span>}
              </button>
              <button type="button" className="tree-action" disabled={leaving || held}
                aria-label={`胶囊操作 ${capsule.title}`} aria-expanded={actions.menu?.id === capsule.id}
                onClick={event => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  actions.showMenu(capsule.id, { x: rect.left, y: rect.bottom });
                }}>⋯</button>
            </li>
          );
        })}
      </ul>
      {slot && (offered ? <IdeaChip offer={offered} /> : <div className="idea-chip" hidden aria-hidden="true" />)}
      {history && <EarlierCapsules capsules={capsules} onRecall={async id => {
        await onRecall(id);
        if (list.current) list.current.scrollTop = 0;
      }} onDelete={onDelete} onClose={() => setHistory(false)} />}
    </section>
    <SectionDivider part="capsule" compact={!expanded} expand={setExpanded} />
  </>);
}
