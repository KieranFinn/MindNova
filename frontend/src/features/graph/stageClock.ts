import { timing } from '../../shared/motion.ts';
import { EMPTY_STAGE, type Entrance, type Stage } from './stage.ts';
import { scheduleGrowth, type Growth } from './growth.ts';

export const REST = { ...EMPTY_STAGE, growth:new Map<string,Growth>(), until:new Map<string, number>(), next:Infinity, beat:0 };

/** 进退场各自计时，共用最近一次到期的唤醒。标题刷新和后续节点进出都不会给旧动画续时。 */
export function timeStage(stage: Stage, previous: typeof REST, now: number, beat: number) {
  const { cast, nodes } = stage;
  const until = new Map<string, number>();
  let next = Infinity;
  const continuing = cast === previous.cast;
  const alive = (key: string, duration: number) => {
    const prior = continuing ? previous.until.get(key) : undefined;
    const end = Math.min(prior ?? Infinity, now + Math.min(duration, beat));
    if (end <= now) return false;
    next = Math.min(next, end);
    until.set(key, end);
    return true;
  };
  const births = new Map<string, Entrance>();
  const growth = new Map<string,Growth>();
  let index = 0;
  for (const [id, kind] of stage.births) {
    if (kind === 'still') continue;
    // 还没淡完就撤销，卡片仍在原处，不再从父节点走一遍。
    if (continuing && (previous.until.get('out' + id) ?? 0) > now) continue;
    if (!alive(kind + id, beat)) continue;
    births.set(id,kind);
    const existing = continuing && previous.growth.get(id);
    if (existing) growth.set(id,existing);
    else if (index < 16) growth.set(id,scheduleGrowth(kind,now,beat,index++));
  }
  const leaving = Object.fromEntries(Object.entries(stage.leaving).filter(([id]) => alive('out' + id, timing.quick)));
  const solid = new Set<string>();
  // 数据更新时，已经转实的节点仍要画完正在闭合的轮廓。
  for (const id of continuing ? new Set([...previous.solid, ...stage.solid]) : stage.solid) {
    if (nodes[id] && !nodes[id].virtual && alive('solid' + id, timing.move)) solid.add(id);
  }
  return { cast, nodes, births, growth, leaving, solid, until, next, beat };
}
