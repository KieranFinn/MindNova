import { useCallback, useEffect, useState } from 'react';
import { createStore } from 'zustand';
import { creationResult, leavingPage } from '../shared/pending';
import { preferences, safePreferences } from '../shared/preferences';
import { clearBook } from '../features/intent/notebook';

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

/** 同一窗口的草稿各自订阅。写入只改动本次涉及的节点，不用打开时的旧值覆盖其他窗口。 */
function notebook(recover: (id: string, text: string) => void) {
  const drafts = createStore<Texts>(() => read(preferences.getItem(KEY)));
  const watched = new Map<string, { queued?: string }>();
  const getDraft = (id: string) => drafts.getState()[id] ?? '';

  function write(id: string, text: string) {
    const before = getDraft(id);
    if (text === before) return;
    const latest = read(preferences.getItem(KEY));
    if (text || latest[id] === before) preferences.setItem(KEY, JSON.stringify(replace(latest, id, text)));
    drafts.setState(replace(drafts.getState(), id, text), true);
  }

  function setDraft(id: string, value: string, sending?: string) {
    if (!watched.has(id)) {
      const done = creationResult(id);
      if (done) {
        const entry: { queued?: string } = {};
        watched.set(id, entry);
        void done.then(ok => {
          if (watched.get(id) !== entry) return;
          watched.delete(id);
          if (ok || leavingPage()) return;
          // 新建未成功时，只退回本窗口那一问和之后的改写。
          const found = [entry.queued, getDraft(id)].filter(Boolean).join('\n\n');
          write(id, '');
          if (found.trim()) recover(id, found);
        });
      }
    }
    const pending = watched.get(id);
    if (pending && sending) pending.queued = sending;
    write(id, value);
  }

  function dropDrafts(ids: Iterable<string>) {
    const next = { ...drafts.getState() };
    const latest = read(preferences.getItem(KEY));
    for (const id of ids) {
      clearBook(id);
      watched.delete(id);
      delete latest[id];
      delete next[id];
    }
    preferences.setItem(KEY, JSON.stringify(latest));
    drafts.setState(next, true);
  }
  return { drafts, setDraft, getDraft, dropDrafts };
}

export function useDrafts() {
  const [unsent, update] = useState(() => read(tab.getItem(UNSENT)));
  const [book] = useState(() => notebook((id, value) => update(state => replace(state, id, value))));
  useEffect(() => {
    if (Object.keys(unsent).length) tab.setItem(UNSENT, JSON.stringify(unsent));
    else tab.removeItem(UNSENT);
  }, [unsent]);
  const keepUnsent = (id: string, text: string) => update(state => replace(state, id, text));
  const discard = (id: string) => keepUnsent(id, '');
  const canPrefill = useCallback((id: string) =>
    !book.getDraft(id) && !unsent[id] && !read(preferences.getItem(KEY))[id], [book, unsent]);
  return { ...book, unsent, keepUnsent, discard, canPrefill };
}
