import { build } from './prepare';

self.onmessage = (event: MessageEvent<string>) => {
  try {
    self.postMessage(build(event.data));
  } catch (error) {
    self.postMessage({ error: error instanceof RangeError ? '页面过大或计算过于复杂，已保留源码。' : '未能整理此页面，已保留源码。' });
  }
};
