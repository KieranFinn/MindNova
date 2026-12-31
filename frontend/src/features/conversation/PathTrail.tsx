import { memo, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { WindowRows } from '../../shared/WindowRows';
import { onPhone } from '../../shared/shell';
import { isSubmitKey } from '../../shared/keyboard';
import { Modal } from '../../shared/Modal';
import type { ConversationNode } from '../../shared/types';

interface PathProps {
  path: ConversationNode[];
  onChoose: (id: string) => void;
}

const MORE_WIDTH = onPhone ? 44 : 36;

/** 方向键只移动焦点。确认切换前保留当前对话和草稿。 */
function follow(event: KeyboardEvent<HTMLElement>) {
  if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
  const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  const buttons = [...event.currentTarget.querySelectorAll('button')];
  const index = buttons.findIndex(button => button === event.target);
  if (index < 0) return;
  event.preventDefault();
  if (event.key === 'Home') buttons[0]?.focus();
  else if (event.key === 'End') buttons[buttons.length - 1]?.focus();
  else buttons[index + (event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1)]?.focus();
}

/** 只移动路径条。换到很深的分支时，不能把下面的对话或上面的窗口拖动区一起滚走。 */
export const PathTrail = memo(function PathTrail({ path, onChoose, onOpen }: PathProps & { onOpen: () => void }) {
  const trail = useRef<HTMLElement>(null);
  const [limit, setLimit] = useState<number>();
  const [compact, setCompact] = useState(false);
  const current = path[path.length - 1]?.id;
  // 宽度测量只需最近几级。更早的路径可从「完整路径」搜索、跳转。
  const recent = path.slice(-24);
  const earlier = recent.length < path.length;
  const titles = recent.map(node => node.title).join('\n');
  useLayoutEffect(() => {
    const nav = trail.current;
    const row = nav?.parentElement;
    if (!nav || !row) return;
    const reveal = () => {
      // 标题可用宽度受搜索、撤回和停靠影响。手机窄栏只展示当前节点，点标题查看完整路径。
      if (onPhone) {
        const short = row.clientWidth < 360;
        setCompact(short);
        if (short) {
          setLimit(undefined);
          nav.scrollLeft = nav.scrollWidth;
          return;
        }
      }
      // 留下能完整放下的最近几级。避免左端只露半行，完整路径和键盘顺序仍保留。
      const widths = [...nav.querySelectorAll('button')].map(button =>
        button.parentElement!.getBoundingClientRect().width + button.scrollWidth - button.clientWidth);
      // 标题栏据此决定正中的标志要不要让位。只看当前标题，不为更早的几级挪动它。
      const needed = Math.ceil(widths[widths.length - 1] ?? 0) + (path.length > 1 ? MORE_WIDTH : 0);
      row.closest<HTMLElement>('.header-side')?.style.setProperty('--title-room', needed + 'px');
      const total = row.clientWidth;
      if (earlier || widths.reduce((sum, value) => sum + value, 0) > total + 1) {
        const room = Math.max(0, total - MORE_WIDTH);
        let width = 0;
        for (const item of widths.reverse()) {
          if (width + item > room) break;
          width += item;
        }
        setLimit(width || room);
      } else setLimit(undefined);
      nav.scrollLeft = nav.scrollWidth;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(row);
    return () => observer.disconnect();
  }, [current, earlier, titles, compact, path.length]);
  useLayoutEffect(() => {
    if (trail.current) trail.current.scrollLeft = trail.current.scrollWidth;
  }, [limit]);

  return (
    <div className="path-row">
      {limit !== undefined && (
        <button type="button" className="path-all" style={{ width: MORE_WIDTH }} aria-label="查看完整路径" title="查看完整路径"
          aria-haspopup="dialog" onClick={onOpen}>…</button>
      )}
      <nav ref={trail} className="breadcrumbs" style={{ maxWidth: limit }} aria-label="当前路径" onKeyDown={follow}
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.scrollLeft = event.currentTarget.scrollWidth;
        }}>
        {recent.map(({ id, title }, index) => {
          const here = id === current;
          const opens = compact && here;
          return <span key={id} style={opens ? { flexBasis: '100%' } : undefined}>
            {index > 0 && !opens && <span className="breadcrumb-separator" aria-hidden="true">/</span>}
            <button type="button" onClick={opens ? onOpen : () => onChoose(id)} title={title}
              className={opens ? 'current phone-path' : here ? 'current' : ''}
              aria-label={opens ? title + '，查看完整路径' : undefined} aria-haspopup={opens ? 'dialog' : undefined}
              aria-current={here ? 'page' : undefined}>
              {opens ? <span>{title}</span> : title}
            </button>
          </span>;
        })}
      </nav>
    </div>
  );
});

export function PathDialog({ path, onChoose, onClose }: PathProps & { onClose: () => void }) {
  const [find, setFind] = useState('');
  const list = useRef<HTMLOListElement>(null);
  const current = path[path.length - 1]?.id;
  const query = find.trim().toLocaleLowerCase();
  const matches = useMemo(() => (query ? path.filter(node =>
    node.title.toLocaleLowerCase().includes(query)) : [...path]).reverse(), [path,query]);
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = 0; }, [query]);

  return (
    <Modal title="完整路径" onClose={onClose}>
      {path.length > 7 && (
        <input className="search-input path-find" type="search" aria-label="在当前路径中查找" data-modal-focus
          placeholder="在当前路径中查找" value={find} onChange={e => setFind(e.target.value)}
          onKeyDown={event => {
            if (matches.length === 1 && isSubmitKey(event.nativeEvent)) {
              event.preventDefault();
              onChoose(matches[0].id);
            }
          }} />
      )}
      {matches.length === 0 && <p className="empty-note" role="status">当前路径里没有这个标题</p>}
      <ol className="path-choices" onKeyDown={follow} ref={list}>
        <WindowRows list={list} rows={matches} pitch={48} keep={[0, matches.length - 1]} spacer="li">
        {({ id, depth, title }, index, total) => (
          <li key={id} aria-setsize={total} aria-posinset={total ? index + 1 : undefined}>
            <button type="button" aria-current={id === current ? 'page' : undefined} onClick={() => onChoose(id)}
              aria-label={title} title={title} aria-describedby={'level-' + id}>
              <small id={'level-' + id}>{depth ? '第 ' + depth + ' 层' : '起点'}</small>
              <span>{title}</span>
            </button>
          </li>
        )}
        </WindowRows>
      </ol>
    </Modal>
  );
}
