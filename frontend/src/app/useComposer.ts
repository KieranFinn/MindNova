import { useState } from 'react';
import { useAppStore } from '../shared/store';
import { quote } from '../shared/text';
import { useEvent } from '../shared/useEvent';
import { useDrafts } from './useDrafts';

/** 输入框：每个节点各自的草稿，以及从别处往里放东西、把光标放回来。 */
export function useComposer() {
  const book = useDrafts();
  const [finding, setFinding] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const focus = useEvent(() => setFocusRequest((count) => count + 1));

  const add = useEvent((text: string) => {
    const { activeNodeId } = useAppStore.getState();
    if (!activeNodeId) return;
    const draft = book.getDraft(activeNodeId).trimEnd();
    book.setDraft(activeNodeId, draft ? `${draft}\n\n${text}` : text);
    focus();
  });
  const addQuote = useEvent((text: string) => add(quote(text)));
  /** 后端没收下的问题退回来，放在已经写了一半的前面。 */
  const giveBack = useEvent((nodeId: string, content: string) => {
    const current = book.getDraft(nodeId);
    book.setDraft(nodeId, current ? `${content}\n\n${current}` : content);
  });

  return { ...book, focusRequest, focus, add, addQuote, giveBack,
    finding, setFinding, unsentCount: Object.keys(book.unsent).length };
}
