/** 仅限下一问。单项排除保留其他独立材料，按来源排除则由后端连同派生材料过滤。 */
const omissions = new Map<string, Set<number>>();
const skipped = new Set<string>();
const sources = new Map<string, Set<string>>();
const items = new Map<string, Set<string>>();
const changed = () => window.dispatchEvent(new Event('mindnova:selection'));

/** 练习或实验改变后同步各读者。只更新选择、灵感或窗口焦点时，只通知需要它的读者。 */
export function watchStudy(refresh: () => void, ...also: ('focus' | 'mindnova:inspiration' | 'mindnova:selection')[]) {
  const names = ['mindnova:study', ...also];
  for (const name of names) window.addEventListener(name, refresh);
  return () => { for (const name of names) window.removeEventListener(name, refresh); };
}

export function selection(node: string) {
  return {
    omitStudy: [...(omissions.get(node) ?? [])], skipStudy: skipped.has(node),
    omitSources: [...(sources.get(node) ?? [])], omitContext: [...(items.get(node) ?? [])],
  };
}

export function omit(node: string, seq?: number) {
  if (seq === undefined) skipped.add(node);
  else {
    const hidden = omissions.get(node) ?? new Set<number>();
    if (hidden.size < 128) hidden.add(seq);
    else skipped.add(node);
    omissions.set(node, hidden);
  }
  changed();
}

export function omitContext(node: string, key: string, source = false) {
  const map = source ? sources : items;
  const keys = map.get(node) ?? new Set<string>();
  keys.add(key);
  map.set(node, keys);
  changed();
}

export function restoreSelection(node: string, part?: 'study' | 'context') {
  let removed = false;
  for (const map of part === 'study' ? [omissions, skipped] : part === 'context' ? [sources, items]
    : [omissions, skipped, sources, items]) {
    if (map.delete(node)) removed = true;
  }
  if (removed) changed();
}
