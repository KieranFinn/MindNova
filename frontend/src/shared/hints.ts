import { create } from 'zustand';
import { preferences } from './preferences.ts';

/** 说明文字什么时候出现。操作名称、状态、报错、费用和删除的后果不归它管，任何一档都一直显示。 */
export type HintMode = 'never' | 'first' | 'always';

/**
 * 每段说明一个编号，后面是内容的版本。改了意思就加一，看过旧的人会再看到一次。
 * 新功能的说明也要登记在这里，用 <Hint> 显示，不能自己写死在页面上。
 */
export const HINTS = {
  'welcome.about': 1,
  'region.what': 1,
  'capsule.what': 1,
  'capsule.keep': 1,
  'capsule.references': 1,
  'talk.first': 1,
  'talk.branch': 1,
  'talk.virtual': 1,
  'diagrams.preview': 1,
  'diagrams.export': 1,
  'composer.keys': 1,
  'composer.fill': 1,
  'composer.sources': 1,
  'context.what': 1,
  'graph.moves': 1,
  'graph.path': 1,
  'graph.drop': 1,
  'graph.aside': 1,
  'graph.hierarchy': 1,
  'graph.network': 1,
  'graph.treePreview': 1,
  'graph.groups': 1,
  'graph.suggestions': 1,
  'relations.semantic': 1,
  'graph.empty': 1,
  'root.peer': 1,
  'abstract.what': 1,
  'relations.what': 1,
  'relations.limits': 1,
  'relations.save': 1,
  'relations.manual': 1,
  'merge.pick': 1,
  'merge.partner': 1,
  'extend.draft': 1,
  'knowledge.what': 1,
  'knowledge.from': 1,
  'knowledge.capsule': 1,
  'report.what': 1,
  'report.meanwhile': 1,
  'report.counting': 1,
  'settings.offline': 1,
  'settings.preset': 1,
  'settings.profiles': 1,
  'settings.limits': 1,
  'settings.tasks': 1,
  'settings.capabilities': 1,
  'settings.import': 1,
  'settings.backup': 1,
} as const;
export type HintId = keyof typeof HINTS;

interface HintBook {
  mode: HintMode;
  seen: Partial<Record<HintId, number>>;
  /** 换档位、重新显示时加一，正开着的页面据此重新决定。 */
  round: number;
  wants: (id: HintId) => boolean;
  setMode: (mode: HintMode) => void;
  /** 真的看见了，才算看过一次。 */
  read: (id: HintId) => void;
  forget: () => void;
}

const KEY = 'mindnova_hints';
const MODES: HintMode[] = ['never', 'first', 'always'];

function restore(text: string | null): Pick<HintBook, 'mode' | 'seen'> {
  try {
    const { mode, seen } = JSON.parse(text ?? '{}') as Partial<HintBook>;
    return { mode: MODES.find((item) => item === mode) ?? 'first', seen: seen && typeof seen === 'object' ? seen : {} };
  } catch {
    return { mode: 'first', seen: {} };
  }
}

export function createHintBook(storage: Pick<Storage, 'getItem' | 'setItem'>) {
  return create<HintBook>((set, get) => {
    const keep = (change: Partial<HintBook>) => {
      set(change);
      const { mode, seen } = get();
      storage.setItem(KEY, JSON.stringify({ mode, seen }));
    };
    return {
      ...restore(storage.getItem(KEY)),
      round: 0,
      wants: (id) => {
        const { mode, seen } = get();
        return mode === 'always' || (mode === 'first' && seen[id] !== HINTS[id]);
      },
      setMode: (mode) => keep({ mode, round: get().round + 1 }),
      read: (id) => {
        const { mode, seen } = get();
        if (mode !== 'never' && seen[id] !== HINTS[id]) keep({ seen: { ...seen, [id]: HINTS[id] } });
      },
      forget: () => keep({ seen: {}, round: get().round + 1 }),
    };
  });
}

export const useHints = createHintBook(preferences);
