import { flatten } from '../../shared/text.ts';

/** 只留文字和数字：原文里的加粗、列表符号，排版之后就看不见了。 */
const LETTERS = /[\p{L}\p{N}]/u;

/** 一句原文在排好版的文字里从哪到哪；找不到就是 null。 */
export function findQuote(shown: string, quote: string): [number, number] | null {
  const page = flatten(shown, LETTERS);
  const { flat } = flatten(quote, LETTERS);
  const start = flat ? page.flat.indexOf(flat) : -1;
  return start < 0 ? null : [page.at[start], page.at[start + flat.length - 1] + 1];
}

const textsIn = (node: Node): Text[] => (node instanceof Text ? [node] : Array.from(node.childNodes).flatMap(textsIn));

/** 在一条消息里找到那句话。公式之类排版后对不上的，返回空，由整条消息来提示。 */
export function rangeOf(article: Element, quote: string): Range | null {
  const texts = textsIn(article.querySelector('.markdown') ?? article);
  const found = findQuote(texts.map((text) => text.data).join(''), quote);
  if (!found) return null;
  const range = new Range();
  let start = 0;
  for (const text of texts) {
    const end = start + text.length;
    if (found[0] >= start && found[0] < end) range.setStart(text, found[0] - start);
    if (found[1] > start && found[1] <= end) range.setEnd(text, found[1] - start);
    start = end;
  }
  return range;
}

/** 把一句话标出来，返回擦掉的办法。旧系统不支持时返回空，由整条消息来提示。 */
export function markRange(range: Range): (() => void) | null {
  if (typeof Highlight === 'undefined' || !CSS.highlights) return null;
  CSS.highlights.set('evidence', new Highlight(range));
  return () => { CSS.highlights.delete('evidence'); };
}
