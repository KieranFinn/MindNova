import { BaseEdge, type EdgeProps } from '@xyflow/react';
import { LEVEL, type Route } from './branchColumns';
import { NODE_SIZE } from './layout';
import { GrowthEdge } from './GrowthEdge';

type Corner = [number, number];
/** 同组共用线段，转角到节点间保留一段直线。 */
function rounded(corners: Corner[]): string {
  let path = 'M' + corners[0].join(',');
  for (let i = 1; i + 1 < corners.length; i++) {
    const [a, b] = corners[i - 1], [x, y] = corners[i], [c, d] = corners[i + 1];
    const r = Math.min(8, Math.hypot(x - a, y - b) / 2, Math.hypot(c - x, d - y) / 2);
    path += 'L' + (x - Math.sign(x - a)*r) + ',' + (y - Math.sign(y - b)*r) +
      'Q' + x + ',' + y + ' ' + (x + Math.sign(c - x)*r) + ',' + (y + Math.sign(d - y)*r);
  }
  return path + 'L' + corners[corners.length - 1].join(',');
}

function branchPath(route: Route | undefined, sx: number, sy: number, tx: number, ty: number) {
  const half = NODE_SIZE.width / 2;
  const mid = ty + NODE_SIZE.height / 2;
  const turn = sy + LEVEL/2;
  switch (route?.kind) {
    case undefined: {
      // 临时聚焦视图侧边接入，宽分支共享中间竖线。保持原有卡片边缘的转角。
      const side = Math.sign(tx - sx);
      if (Math.abs(tx - sx) < half + 8 || ty <= sy) return rounded([[sx, sy], [tx, ty]]);
      return 'M' + sx + ',' + sy + ' V' + (mid - 8) + ' q0,8 ' + side * 8 + ',8 H' + (tx - side * half);
    }
    case 'turn': {
      const side = Math.sign(tx - sx);
      return rounded([[sx + side*half, sy - NODE_SIZE.height / 2], [tx - side*half, mid]]);
    }
    case 'stem': {
      const start = sx - half + 8;
      return rounded([[start, sy], [start, mid], [tx - half, mid]]);
    }
    case 'rail': {
      const rail = tx - half - (route.inset ?? 20);
      return rounded([[sx, sy], [sx, turn], [rail, turn], [rail, mid], [tx - half, mid]]);
    }
    case 'fork':
      return rounded([[sx, sy], [sx, turn], [tx, turn], [tx, ty]]);
    default:
      return rounded([[sx, sy], [tx, ty]]);
  }
}

export function BranchEdge({id, sourceX, sourceY, targetX, targetY, data, style}: EdgeProps) {
  const route = data?.route as Route | undefined;
  const d = branchPath(route, sourceX, sourceY, targetX, targetY);
  return <GrowthEdge path={d} data={data}>
    <BaseEdge id={id} path={d} style={style} interactionWidth={route ? 0 : undefined} />
  </GrowthEdge>;
}
