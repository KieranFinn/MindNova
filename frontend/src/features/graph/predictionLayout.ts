import type { LayoutPosition } from '../../shared/types';
import { NODE_SIZE, type Point, type Size, type Topic } from './layout.ts';

/** 每个方向一到就占自己的槽位。未收到的位置只用于取景，既不画假节点，也不进入键盘导航。 */
export function predictionLayout(parent:Topic, items:Topic[], size:Size, bound:number|null, selected:number, requested?:number) {
  // “不限”只受当前页空间约束，翻页时不需要重新生成或挪动原来的节点。
  const limit = bound ?? Infinity;
  const width = NODE_SIZE.width;
  const across = size.width >= 600 && (width+24)*limit*.73 < size.width;
  // 与取景保持同一缩放下限，常规右栏也能一屏放下两列四行。
  const minZoom = .68, gutter = 48;
  const pairFits = (width * 2 + gutter) * minZoom <= size.width - 20;
  const paired = !across && limit > 1 && ((size.width >= 326 && size.height < 370) || (limit > 4 && pairFits));
  const columns = across ? limit : paired ? 2 : 1;
  const rows = Math.max(1,Math.floor((size.height-18-NODE_SIZE.height*minZoom)/(88*minZoom)));
  const capacity = Math.min(limit,rows*columns);
  const pages = Math.max(1,Math.ceil(items.length/capacity));
  const page = Math.max(0,Math.min(pages-1,requested ?? Math.floor(Math.max(0,selected)/capacity)));
  const gap = Math.min(164,Math.max(88,(size.height-96)/Math.ceil(capacity/columns)));
  const slots:Point[] = [{ x:0, y:0 }];
  for (let i=0;i<capacity;i++) {
    const col = i%columns;
    const x = columns === 1 ? limit === 1 ? 0 : Math.min(126,size.width/3)
      : (col-(columns-1)/2)*(width+(paired ? gutter : 26));
    slots.push({ x, y:gap*(1+Math.floor(i/columns)) });
  }
  const shown:Record<string,Topic> = { [parent.id]:parent };
  const positions:LayoutPosition[] = [{ nodeId:parent.id,...slots[0] }];
  items.slice(page*capacity,(page+1)*capacity).forEach((item,i)=>{
    shown[item.id] = item;
    positions.push({ nodeId:item.id,...slots[i+1] });
  });
  return { shown,positions,slots,pages,page,across:across || limit === 1 };
}
