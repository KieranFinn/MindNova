import type { Anchor } from '../../shared/api/insightReader';

/** 两处共用证据标签。回放权限和有效期由打开它的读者核对。 */
export function EvidenceLinks({ rows, replay }: { rows: Anchor[]; replay: (seq: number) => void }) {
  return <div className="citations unit-actions">{rows.map(({seq, label}) =>
    <button type="button" className="citation" key={seq} title={'回放 · ' + label}
      onClick={() => replay(seq)}>{label} ↗</button>)}</div>;
}
