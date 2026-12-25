import { zonesFor, type MeetAction } from './meeting';
import type { Meeting } from './useMeet';

const LABELS: Record<MeetAction, string> = { merge: '融合', extend: '延伸' };

/** 停够一秒后，在对方下面展开的两个落区。拖动时手一直按着，所以它们不是按钮，由 useMeet 算手在哪。 */
export function MeetZones({ meeting }: { meeting: Meeting }) {
  const { above, zones } = zonesFor(meeting.box, meeting.canvas);
  if (meeting.reason) {
    return (
      <p className="meet-reason" role="status" style={{ left: zones.extend.x - 4, top: zones.merge.y }}>{meeting.reason}</p>
    );
  }
  return (
    <div className={`meet-zones ${above ? 'above' : ''}`} role="status" aria-label="松手选择融合或延伸">
      {(Object.keys(zones) as MeetAction[]).map((action) => (
        <span
          key={action}
          className={meeting.zone === action ? 'over' : ''}
          data-zone={action}
          style={{ left: zones[action].x, top: zones[action].y, width: zones[action].width, height: zones[action].height }}
        >
          {LABELS[action]}
        </span>
      ))}
    </div>
  );
}
