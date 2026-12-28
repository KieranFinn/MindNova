import { zonesFor, type DropAction } from './meeting';
import type { Meeting } from './useMeet';

const LABELS: Record<DropAction, string> = { merge: '融合', extend: '延伸', above: '成为上层', below: '成为下层' };

/** 拖到另一节点上方后短暂停留，展开操作区。拖动时手一直按着，所以它们不是按钮，由 useMeet 算手在哪。 */
export function MeetZones({ meeting }: { meeting: Meeting }) {
  const { above, zones } = zonesFor(meeting.box, meeting.canvas);
  if (meeting.reason) {
    return (
      <p className="meet-reason" role="status" style={{ left: zones.extend.x - 4, top: zones.merge.y }}>{meeting.reason}</p>
    );
  }
  return (
    <div className={`meet-zones ${above ? 'above' : ''}`} role="status" aria-label="松手选择融合、延伸或层级">
      {(Object.keys(zones) as DropAction[]).map((action) => (
        <span
          key={action}
          className={meeting.zone === action ? 'over' : ''}
          aria-disabled={!!meeting.reasons[action]}
          data-zone={action}
          style={{ left: zones[action].x, top: zones[action].y, width: zones[action].width, height: zones[action].height }}
        >
          {LABELS[action]}
        </span>
      ))}
      {meeting.zone && meeting.reasons[meeting.zone] && (
        <p className="meet-note">{meeting.reasons[meeting.zone]}</p>
      )}
    </div>
  );
}
