import type { Viewport } from './viewport.ts';

export type MapScope = { side?: boolean; full?: boolean };
type Camera = { view: string; position: Viewport };
type Entry = { scope?: MapScope; side?: Camera; full?: Camera };

/** 每个视图只记侧栏、全屏各一次手动操作。尺寸只校验快照，拖宽不会增加条目。 */
const views = new Map<string, Entry>();

export function readView(key?: string) {
  return key ? views.get(key) : undefined;
}

export function saveView(key: string | undefined, changes: Entry) {
  if (!key) return; // 回放不读写工作区的镜头。
  const next = { ...views.get(key), ...changes };
  views.delete(key);
  if (views.size >= 120) views.delete(views.keys().next().value!);
  views.set(key, next);
}
