import { memo, useEffect, useRef, useState, type ComponentPropsWithoutRef } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { CopyButton } from '../../shared/CopyButton';
import { ErrorBoundary } from '../../shared/ErrorBoundary';
import { hardBreaks, normalizeMath } from '../../shared/text';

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

function CodeBlock({ node: _node, ...props }: ComponentPropsWithoutRef<'pre'> & { node?: unknown }) {
  const block = useRef<HTMLPreElement>(null);
  return (
    <div className="code-block">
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
  /** 人自己打的换行原样保留；模型的换行按 Markdown 规则处理。 */
  keepLineBreaks?: boolean;
}

export const Markdown = memo(function Markdown({ text, keepLineBreaks = false }: MarkdownProps) {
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
        <ReactMarkdown
          components={components}
          remarkPlugins={[remarkGfm, ...(rich?.remarkPlugins ?? [])]}
          rehypePlugins={rich?.rehypePlugins}
        >
          {rich ? normalizeMath(source) : source}
        </ReactMarkdown>
      </ErrorBoundary>
    </div>
  );
});
