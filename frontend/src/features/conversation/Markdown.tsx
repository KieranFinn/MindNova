import { memo, useEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef } from 'react';
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { CopyButton } from '../../shared/CopyButton';
import { ErrorBoundary } from '../../shared/ErrorBoundary';
import { hardBreaks, normalizeMath } from '../../shared/text';
import { MarkdownStream } from './markdownStream';
import { onPhone } from '../../shared/shell';

type Rich = typeof import('./richPlugins').richPlugins;

const NEEDS_RICH = /```|\$|\\\(|\\\[/;
let loaded: Rich | null = null;

/** 只有出现公式或代码块时，才去加载对应的插件；加载好之前先按普通文本显示。 */
function useRichPlugins(needed: boolean): Rich | null {
  const [rich, setRich] = useState(loaded);
  useEffect(() => {
    if (!needed || rich) return;
    let active = true;
    import('./richPlugins').then((module) => {
      loaded = module.richPlugins;
      if (active) setRich(loaded);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [needed, rich]);
  return needed ? rich : null;
}

function CodeBlock({ node, ...props }: ComponentPropsWithoutRef<'pre'> & ExtraProps) {
  const block = useRef<HTMLPreElement>(null);
  const code = node?.children[0];
  const language = onPhone && code?.type === 'element'
    ? String(code.properties.className).match(/(?:^|[,\s])language-([\w.+#-]{1,28})(?:$|[,\s])/)?.[1] : undefined;
  return (
    <div className="code-block" data-language={onPhone ? language || '代码' : undefined}>
      <CopyButton className="code-copy" text={() => block.current?.textContent ?? ''} />
      <pre ref={block} {...props} />
    </div>
  );
}

const components: Components = {
  pre: CodeBlock,
  a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
  // 不自动加载模型给的图片：图片地址能把对话内容带给别的网站。改成链接，由人决定点不点
  img: ({ src, alt }) => (
    <a href={typeof src === 'string' ? src : undefined} target="_blank" rel="noreferrer">图片：{alt || '未命名'} ↗</a>
  ),
};

interface MarkdownProps {
  text: string;
  streaming?: boolean;
  /** 人自己打的换行原样保留；模型的换行按 Markdown 规则处理。 */
  keepLineBreaks?: boolean;
}

// 仍用原来的链接过滤、图片保护、公式、高亮和复制功能。
const Block = memo(ReactMarkdown);
function Body({ source, rich, streaming }: { source: string; rich: Rich | null; streaming: boolean }) {
  // 收尾时重新核对完整正文，保留相同的组件层级，避免代码横向滚动位置和复制状态丢失。
  const [fromStream] = useState(streaming);
  const parser = useMemo(() => streaming || fromStream ? new MarkdownStream(rich?.remarkPlugins) : null,
    [streaming, fromStream, rich]);
  const plugins = useMemo(() => [remarkGfm, ...(rich?.remarkPlugins ?? [])], [rich]);
  const blocks = parser?.read(source) ?? [source];
  return <>{blocks.flatMap((text, i) => {
    const block = <Block key={i} components={components} remarkPlugins={plugins}
      rehypePlugins={rich?.rehypePlugins}>{text}</Block>;
    return i ? ['\n', block] : [block];
  })}</>;
}

export const Markdown = memo(function Markdown({ text, keepLineBreaks = false, streaming }: MarkdownProps) {
  const rich = useRichPlugins(NEEDS_RICH.test(text));
  // 密集图示之间常常只有一行说明。这个保守集合不含 Markdown 标记、缩进、
  // 自动链接、转义和段内换行，省去为每一小段构建完整语法树的成本。
  const line = text.trim();
  if (line && !/(^|\n)(?: {4}|\t)/.test(text)
    && /^[\p{L}\p{N} ，、。；？！“”「」《》·：×（）]+$/u.test(line)) {
    return <div className="markdown"><p>{line}</p></div>;
  }
  const source = keepLineBreaks ? hardBreaks(text) : text;
  return (
    <div className="markdown">
      <ErrorBoundary fallback={<p className="plain-text">{text}</p>}>
        <Body source={rich ? normalizeMath(source) : source} rich={rich} streaming={!!streaming && !keepLineBreaks} />
      </ErrorBoundary>
    </div>
  );
});
