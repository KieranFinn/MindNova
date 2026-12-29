import { memo, useMemo } from 'react';
import { ErrorBoundary } from '../../../shared/ErrorBoundary';
import { Markdown } from '../../conversation/Markdown';
import { extractHtml } from './extract';
import { HtmlPreview } from './HtmlPreview';

type Props = { text: string; complete?: boolean; streaming?: boolean; authored?: boolean };

// 只收起旧回答里单独一句“另存后用浏览器打开”。原文、代码、复制、证据和送往模型的内容不变。
function inlineProse(text: string) {
  if (text.includes('\x60\x60\x60') || text.includes('~~~')) return text;
  return text
    .replace(/(^|[。！？\n])([ \t]*)(?:请|你可以|只需|直接)?(?:将|把)?(?:以下|下列|下面的?|上述|这段|全部)?(?:代码|内容|文件|页面)?(?:复制[，, ]*)?(?:并|后)?(?:另存为?|保存为?|存为)[^。！？\n]{0,110}\.html?[^。！？\n]{0,48}(?:浏览器(?:中|里)?打开|双击打开|双击运行)[^。！？\n]{0,8}(?:[。！]|$)/gim, '$1$2')
    .replace(/(^|[.!?]\s+)[ \t]*(?:please\s+)?save (?:this |it |the [\w ]{1,20} )?as [^\n]{1,75}\.html?[^\n]{0,22}open (?:it |the file )?in (?:your |a |the )?browser[.!]/gim, '$1');
}

/** 主对话、来源对话、回放共用。用户粘贴完整网页也能就地查看，普通的标签问题仍按原话显示。 */
export const HtmlContent = memo(function HtmlContent({ text, complete, streaming, authored }: Props) {
  const pieces = useMemo(() => {
    if (!complete && !streaming) return null;
    if (authored && !/^\s*(?:<!doctype\s+html\b|<html\b|<svg\b|(?:\x60{3,}|~{3,})[ \t]*(?:html5?|svg|htm)\b)/i.test(text)) {
      return null;
    }
    return extractHtml(text, !!streaming);
  }, [text, complete, streaming, authored]);
  if (!pieces) return <Markdown text={text} keepLineBreaks={authored} streaming={streaming} />;
  const simplify = !authored && pieces.some(part => part.type === 'html');
  return <>{pieces.map(piece => {
    if (piece.type === 'text') {
      const prose = simplify ? inlineProse(piece.text) : piece.text;
      return prose.trim() ? <Markdown key={'text-' + piece.at} text={prose} keepLineBreaks={authored}
        streaming={streaming} /> : null;
    }
    if (piece.type === 'waiting' || !complete || streaming) {
      return <div key={'waiting-' + piece.at} className="figure-pending" role="status">正在接收交互页面…</div>;
    }
    return <ErrorBoundary key={'html-' + piece.at} fallback={<pre className="plain-text">{piece.source}</pre>}>
      <HtmlPreview source={piece.source} title={piece.title} />
    </ErrorBoundary>;
  })}</>;
});
