import { onPhone } from '../../shared/shell';
import { useLayoutEffect, useRef } from 'react';
import type { SpaceActions } from '../../app/useSpaceActions';
import { useRovingList } from '../../shared/useRovingList';
import { useFlip } from '../../shared/useFlip';
import type { CapsuleDrag } from '../capsule/useCapsuleDrag';
import { NodePerch } from '../companion/Companion';

interface Props {
  actions: SpaceActions;
  drag: CapsuleDrag;
  active: string | null;
  onSelect: (id: string) => void;
}

/** 视口的一部分，不进入星图坐标系。缩放和整理只影响上面的节点。 */
export function FreeShelf({ actions, drag, active, onSelect }: Props) {
  const { heads, owners, sizes, parked } = actions.spaces;
  const here = active && owners.get(active);
  const held = drag.held?.phase === 'held';
  const over = actions.drag.held?.over === 'shelf' || (held && drag.held?.over?.kind === 'shelf');
  const current = useRef<HTMLButtonElement>(null);
  const strip = useRovingList();
  useLayoutEffect(() => {
    const item = current.current, list = strip.current;
    if (!item || !list) return;
    // 读最终布局，避免相邻项仍在滑动时把清单拉到旧位置。
    const reveal = () => {
      const left = item.offsetLeft, right = left + item.offsetWidth;
      if (left < list.scrollLeft) list.scrollLeft = left - 8;
      else if (right > list.scrollLeft + list.clientWidth) list.scrollLeft = right - list.clientWidth + 8;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    observer.observe(item);
    return () => observer.disconnect();
  }, [here, heads.length]);
  useFlip(strip, heads, 'x');
  return (
    <section className="free-shelf" data-space="shelf" data-receive={over || undefined} aria-label="区域自由区">
      <div className="shelf-caption">
        <span>自由区</span>
        {owners.size > 0 && <span className="count-badge">{owners.size}</span>}
        {over ? <small>松手暂存</small> : !onPhone && owners.size > 0 && <small>无子节点时可拖回上方</small>}
      </div>
      {!heads.length ? !onPhone && <div className="shelf-empty">把节点或灵感胶囊拖到这里</div> :
        <div className="shelf-strip" ref={strip} onWheel={event => {
          const list = event.currentTarget;
          if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && list.scrollWidth > list.clientWidth) {
            list.scrollLeft += event.deltaY;
          }
        }}>
          {heads.map(node => {
            const selected = here === node.id;
            const below = (sizes.get(node.id) ?? 1) - 1;
            return (
              <div className="shelf-row" key={node.id} data-roving-item data-selected={selected} data-flip={node.id}>
              <button type="button" className="shelf-item" data-roving-primary ref={selected ? current : undefined}
                title={node.title} aria-current={selected ? 'page' : undefined} data-space-node={node.id}
                data-grabbed={actions.drag.held?.node.id === node.id || undefined}
                onContextMenu={event => {
                  event.preventDefault();
                  actions.showMenu(node.id, { x: event.clientX, y: event.clientY });
                }}
                onPointerDown={event => actions.drag.press(node, event)}
                onClick={event => { if (!event.detail || !actions.drag.justDragged()) onSelect(node.id); }}>
                <strong>{node.title}</strong>
                <small>{selected && active && node.id !== active ? parked[active]?.title :
                  below ? `${below} 个分支` : node.rounds ? `${node.rounds} 轮对话` :
                    node.researchCount ? `${node.researchCount} 条资料` : '新思路'}</small>
                <NodePerch id={node.id}/>
              </button>
              </div>
            );
          })}
        </div>}
    </section>
  );
}
