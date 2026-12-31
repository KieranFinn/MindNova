import { useLayoutEffect, useRef } from 'react';
import type { Topic } from '../graph/layout';
import { FIXED_BRANCH, fromAnswer } from '../space/model';
import { zonesFor, type DropAction } from './meeting';
import type { Meeting } from './useMeet';

const LABELS: Record<DropAction, string> = { merge: '融合', extend: '延伸', above: '成为上层', below: '成为下层' };

/** 只在指向另一个节点时给出提示。提示贴着目标，避开操作区，不跟随每个鼠标事件重新测量。 */
function Hint({ meeting: {box,canvas,blocked}, source, layout }: {
  meeting: Meeting; source: Topic; layout: ReturnType<typeof zonesFor> | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const fixed = fromAnswer(source);
  // 即使操作区还没展开也先给它留位，靠近画布边缘时提示绕到整组外面。
  const zones = layout ? Object.values(layout.zones) : [];
  const top = Math.min(box.y, ...zones.map(z => z.y));
  const bottom = Math.max(box.y + box.height, ...zones.map(z => z.y + z.height));
  const below = layout?.above;
  useLayoutEffect(() => {
    const el = ref.current!;
    const { offsetWidth: w, offsetHeight: h } = el;
    const x = Math.max(4, Math.min(box.x + (box.width - w) / 2, canvas.width - w - 4));
    const gap = Math.max(10,40-box.height/2);
    const up = top - h - gap, down = bottom + gap;
    const y = (below ? [down, up] : [up, down]).find(at => at >= 4 && at + h <= canvas.height - 4);
    el.style.visibility = y === undefined ? 'hidden' : '';
    if (y !== undefined) el.style.transform = `translate(${x}px,${y}px)`;
  }, [box, canvas, source.title, fixed, below, top, bottom, blocked]);
  return <div ref={ref} className="graph-carry" aria-hidden="true">
    <strong>{source.title}</strong>
    {blocked ? <small>{blocked}</small> : fixed && <small>{FIXED_BRANCH}</small>}
  </div>;
}

/** 停留才展开操作区。手仍按着，由 useMeet 按指针位置判断选择。 */
export function MeetZones({ meeting, source }: { meeting: Meeting; source: Topic }) {
  const layout = meeting.actions.length ? zonesFor(meeting.box, meeting.canvas, meeting.actions) : null;
  return <>
    {(meeting.blocked || fromAnswer(source) || meeting.open) && <Hint meeting={meeting} source={source} layout={layout} />}
    {meeting.open && layout && <div className={`meet-zones ${layout.above ? 'above' : ''}`} role="status" aria-label="松手选择操作">
      {meeting.actions.map((action) => (
        <span
          key={action}
          className={meeting.zone === action ? 'over' : ''}
          data-zone={action}
          style={{ left: layout.zones[action].x, top: layout.zones[action].y, width: layout.zones[action].width, height: layout.zones[action].height }}
        >
          {LABELS[action]}
        </span>
      ))}
    </div>}
  </>;
}
