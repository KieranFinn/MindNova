import { useCallback, useEffect, useRef, useState } from 'react';
import { creationResult } from '../shared/pending';
import { preferences, safePreferences } from '../shared/preferences';

const KEY = 'deep_mind_hybrid_drafts';
const UNSENT = 'mindnova_unsent_drafts';
const tab = safePreferences(() => window.sessionStorage);
type Texts = Record<string, string>;

function read(stored: string | null): Texts {
  try {
    const value = JSON.parse(stored ?? '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).filter((item): item is [string, string] => typeof item[1] === 'string'));
    }
  } catch { /* 配置受损时仍能输入。 */ }
  return {};
}

function replace(current: Texts, id: string, text: string) {
  const next = { ...current };
  if (text) next[id] = text;
  else delete next[id];
  return next;
}

/** 每个节点一份。新建时先观察结果，失败的草稿仅留在当前窗口，不能写回别的节点。 */
export function useDrafts() {
  const [{ drafts, unsent }, update] = useState(() => ({
    drafts: read(preferences.getItem(KEY)), unsent: read(tab.getItem(UNSENT)),
  }));
  const watched = useRef(new Map<string, { queued?: string }>());
  const previous = useRef(drafts);
  useEffect(() => {
    const before = previous.current;
    if (before === drafts) return;
    // 多窗口编辑不同节点时，每次只合入本窗口实际改过的字，不能用打开时的整张旧表盖掉别处的新草稿。
    const latest = read(preferences.getItem(KEY));
    for (const id of new Set([...Object.keys(before), ...Object.keys(drafts)])) {
      if (before[id] === drafts[id]) continue;
      if (drafts[id]) latest[id] = drafts[id];
      else if (latest[id] === before[id]) delete latest[id];
    }
    previous.current = drafts;
    preferences.setItem(KEY, JSON.stringify(latest));
  }, [drafts]);
  useEffect(() => {
    if (Object.keys(unsent).length) tab.setItem(UNSENT, JSON.stringify(unsent));
    else tab.removeItem(UNSENT);
  }, [unsent]);

  const setDraft = useCallback((id: string, text: string, sending?: string) => {
    const book = watched.current;
    if (!book.has(id)) {
      const done = creationResult(id);
      if (done) {
        const entry: { queued?: string } = {};
        book.set(id, entry);
        void done.then(ok => {
          if (book.get(id) !== entry) return;
          book.delete(id);
          if (ok) return;
          update(state => {
            const found = [entry.queued, state.drafts[id]].filter(Boolean).join('\n\n');
            return {
              drafts: replace(state.drafts, id, ''),
              unsent: found.trim() ? replace(state.unsent, id, found) : state.unsent,
            };
          });
        });
      }
    }
    const pending = book.get(id);
    if (pending && sending) pending.queued = sending;
    update(state => ({ ...state, drafts: replace(state.drafts, id, text) }));
  }, []);

  const dropDrafts = useCallback((ids: Iterable<string>) => {
    const gone = new Set(ids);
    const latest = read(preferences.getItem(KEY));
    for (const id of gone) {
      watched.current.delete(id);
      delete latest[id];
    }
    preferences.setItem(KEY, JSON.stringify(latest));
    update(state => ({
      ...state, drafts: Object.fromEntries(Object.entries(state.drafts).filter(([id]) => !gone.has(id))),
    }));
  }, []);
  const discard = useCallback((id: string) => {
    update(state => ({ ...state, unsent: replace(state.unsent, id, '') }));
  }, []);

  return { drafts, setDraft, dropDrafts, unsent, discard };
}
