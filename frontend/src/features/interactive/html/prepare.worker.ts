import { build } from './prepare';
import type { ThemeId } from '../../../shared/theme';

export type Built = ReturnType<typeof build>;
export function preparePage(source: string, theme: ThemeId, themed = false, library = ''): Built | { error: string } {
  try {
    return build(source, theme, themed, library);
  } catch (error) {
    return { error: error instanceof RangeError ? '页面过大或计算过于复杂，已保留源码。' : '未能整理此页面，已保留源码。' };
  }
}

if (typeof document === 'undefined') {
  self.onmessage = (event: MessageEvent<{ source: string; theme: ThemeId; themed?: boolean; library?: string }>) => {
    self.postMessage(preparePage(event.data.source, event.data.theme, event.data.themed, event.data.library));
  };
  self.postMessage({ ready: true });
}
