import type { ComponentProps } from 'react';
import type Markdown from 'react-markdown';
import 'katex/dist/katex.min.css';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import remarkMath from 'remark-math';

type Plugins = Pick<ComponentProps<typeof Markdown>, 'remarkPlugins' | 'rehypePlugins'>;

/**
 * 公式和代码高亮。体积占了全部脚本的大半，所以单独成包，第一次遇到公式或代码时才加载。
 * 公式写错时就地标出来，不让整条消息画不出来；尺寸设上限，防止一条公式撑满整个屏幕。
 */
export const richPlugins: Plugins = {
  remarkPlugins: [remarkMath],
  rehypePlugins: [
    [rehypeKatex, { throwOnError: false, strict: false, maxSize: 20, errorColor: 'currentColor' }],
    [rehypeHighlight, { detect: false }],
  ],
};
