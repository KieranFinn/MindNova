import type { Message } from '../../shared/types';

export interface ThreadPage {
  messages: Message[];
  loading: boolean;
  error?: string;
}

export type ThreadPages = Record<string, ThreadPage>;

/** 只限制可以从本机重新读取的副本。按访问次序淘汰，正在操作、等待或恢复的页面始终保留。 */
export function rememberPage(pages: ThreadPages, id: string, page: ThreadPage, keep: (id: string) => boolean) {
  const next = { ...pages };
  delete next[id];
  next[id] = page;
  // 只统计闲置页，十二份预算，每份按十万字符折算。长文占用多份。
  let remaining = 12;
  for (const key of Object.keys(next).reverse()) {
    if (key === id || next[key].loading || keep(key)) continue;
    if (!remaining) { delete next[key]; continue; }
    const chars = next[key].messages.reduce((sum, message) => sum + message.content.length, 0);
    const cost = Math.max(1, Math.ceil(chars / 100_000));
    if (cost > remaining) delete next[key];
    else remaining -= cost;
  }
  return next;
}
