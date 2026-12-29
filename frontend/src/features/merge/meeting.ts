import { NODE_SIZE, type Point, type Size } from '../graph/layout.ts';

/** 把一个节点拖到另一个上面。停满这么久才算是有意的。 */
export const HOLD_MS = 420;
export type MeetAction = 'merge' | 'extend';
export type DropAction = MeetAction | 'above' | 'below';
export type Box = Point & Size;

/** 操作区并排放在对方下面，中间留一条路，手移过去的途中不会断开。都是屏幕像素，图谱缩得再小也点得准。 */
const ZONE: Size = { width: 88, height: 44 };
const APART = 8;
const REACH = 12;

const inside = (point: Point, box: Box, margin = 0) =>
  point.x >= box.x - margin && point.x <= box.x + box.width + margin
  && point.y >= box.y - margin && point.y <= box.y + box.height + margin;

const ALL: DropAction[] = ['merge', 'extend', 'above', 'below'];
export function available(merge: string, order?: { above: string; below: string }): DropAction[] {
  return ALL.filter(action => action === 'above' || action === 'below' ? order?.[action] === '' : !merge);
}

/** 命中判断和显示共用合法操作列表。只有一排时，隐藏的第二排不再截获旁边的节点。 */
export function zonesFor(target: Box, canvas: Size, actions = ALL) {
  const cols = Math.min(2, actions.length);
  const rows = Math.ceil(actions.length / 2);
  const cell = {
    width: Math.max(1, Math.min(ZONE.width, (canvas.width - 3 * APART) / 2)),
    height: Math.min(ZONE.height, Math.max(24, (canvas.height - target.height - 2 * REACH - APART) / 3)),
  };
  const width = (cell.width + APART) * cols - APART;
  const height = (cell.height + APART) * rows - APART;
  const below = target.y + target.height + REACH;
  const above = below + height > canvas.height && target.y > canvas.height - below;
  const edge = Math.max(0, Math.min(above ? target.y - REACH - height : below, canvas.height - height));
  const x = Math.max(APART, Math.min(target.x + target.width / 2 - width / 2, canvas.width - width - APART));
  const zones = {} as Record<DropAction, Box>;
  actions.forEach((action, i) => {
    const row = Math.floor(i / 2);
    const single = i === actions.length - 1 && i % 2 === 0;
    zones[action] = {
      x: x + (single ? (width - cell.width) / 2 : i % 2 * (cell.width + APART)),
      y: edge + (above ? rows - 1 - row : row) * (cell.height + APART),
      ...cell,
    };
  });
  return { above, zones };
}

/** 落区和节点之间也保持连接，避免手移到一半选项就消失。 */
export function zoneAt(point: Point, target: Box, canvas: Size, actions = ALL): DropAction | null | false {
  const { zones } = zonesFor(target, canvas, actions);
  const action = actions.find((key) => inside(point, zones[key], APART / 2));
  if (action) return action;
  const all = [target, ...Object.values(zones)];
  const left = Math.min(...all.map(item => item.x));
  const top = Math.min(...all.map(item => item.y));
  const whole = {
    x: left, y: top,
    width: Math.max(...all.map(item => item.x + item.width)) - left,
    height: Math.max(...all.map(item => item.y + item.height)) - top,
  };
  return inside(point, whole, APART) ? null : false;
}

/** 手下面是谁。自己不算。 */
export function nodeUnder(point: Point, boxes: Iterable<[string, Box]>, dragged: string): string | null {
  for (const [id, box] of boxes) if (id !== dragged && inside(point, box)) return id;
  return null;
}

interface Card { id: string; position: Point; className?: string; data?:Record<string,unknown> }
type Camera = Point & { zoom: number };
const hitSize = (item:Card) => (item.data?.star as {hit:number}|undefined)?.hit;

/** 只把手指位置换算一次，命中后才计算卡片边界。坐标相对画布，不读每个节点的 DOM。 */
export function cardAt(point: Point, nodes: readonly Card[], dragged: string, camera: Camera) {
  const x = (point.x - camera.x) / camera.zoom, y = (point.y - camera.y) / camera.zoom;
  let nearest:Card|undefined, best=Infinity;
  for(const node of nodes) {
    if(node.id===dragged||node.data?.predicted||node.className?.includes('leaving'))continue;
    const dx=x-node.position.x-NODE_SIZE.width/2,dy=y-node.position.y-NODE_SIZE.height/2;
    const hit=hitSize(node);
    if(!hit){
      if(Math.abs(dx)<=NODE_SIZE.width/2&&Math.abs(dy)<=NODE_SIZE.height/2)return node;
      continue;
    }
    const d=dx*dx+dy*dy;
    if(d<=hit*hit/4&&d<best){nearest=node;best=d}
  }
  return nearest;
}

export function screenBox(node:Card,{x,y,zoom}:Camera):Box {
  const hit=hitSize(node);
  const width=hit??NODE_SIZE.width,height=hit??NODE_SIZE.height;
  return {
    x:x+(node.position.x+(NODE_SIZE.width-width)/2)*zoom,
    y:y+(node.position.y+(NODE_SIZE.height-height)/2)*zoom,
    width:width*zoom,height:height*zoom,
  };
}
