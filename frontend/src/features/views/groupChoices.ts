import type { GroupDraft } from '../../shared/types';

/** 显示、确认调用和提交视图采用同一份清单。子树里的提问随上层一并取舍。 */
export function groupChoices(draft: GroupDraft | undefined, checked: string[], edits: Record<string, string[]>) {
  const items = draft?.items.map(idea => {
    const picked = edits[idea.id] ?? idea.members;
    const included = idea.members.filter(key => picked.includes(key));
    const leaves = included.flatMap(key => draft.trees[key]);
    return { ...idea, included, leaves };
  }) ?? [];
  const selected = items.filter(idea => checked.includes(idea.id));
  const members = Object.fromEntries(selected.map(idea => [idea.id, idea.included]));
  const leaves = Array.from(new Set(selected.flatMap(idea => idea.leaves)));
  const limited = selected.length > 6 || leaves.length > 18 || selected.reduce((n, item) => n + item.leaves.length, 0) > 30;
  let conflict = '';
  for (const [i, idea] of selected.entries()) {
    if (idea.included.length < 2) {
      conflict = '每组至少保留两个上层主题，也可以取消勾选整组。';
      break;
    }
    const upper = new Set(idea.included);
    for (const lower of selected.slice(0, i)) {
      const common = lower.included.filter(key => upper.has(key)).length;
      if (common && (common !== lower.included.length || common === upper.size)) {
        const a = items.indexOf(lower) + 1;
        const b = items.indexOf(idea) + 1;
        conflict = `第 ${a} 组与第 ${b} 组重复或仅部分重合。请保留完整子组，或取消勾选其中一组。`;
        break;
      }
    }
    if (conflict) break;
  }
  return { items, selected, members, leaves, limited, conflict };
}
