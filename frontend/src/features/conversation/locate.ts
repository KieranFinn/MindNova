import { flatten } from '../../shared/text.ts';

/** 只留文字和数字：原文里的加粗、列表符号，排版之后就看不见了。 */
const LETTERS = /[\p{L}\p{N}]/u;

interface Position { original: string; start: number; end: number }

/** 原话可能出现多次。寻找覆盖指定字符范围的那一次，不能默认跳到第一处。 */
function occurrence(text: string, { original, start, end }: Position): number {
  const chars = Array.from(original);
  if (start < 0 || end > chars.length || start >= end) return -1;
  const first = flatten(chars.slice(0, start).join(''), LETTERS).flat.length;
  const last = first + flatten(chars.slice(start, end).join(''), LETTERS).flat.length;
  const { flat } = flatten(original, LETTERS);
  let count = 0;
  for (let at = flat.indexOf(text); at >= 0 && at <= first; at = flat.indexOf(text, at + 1)) {
    if (at + text.length >= last) return count;
    count++;
  }
  return -1;
}

/** 一句原文在排好版的文字里从哪到哪；找不到就是 null。 */
export function findQuote(shown: string, quote: string, position?: Position): [number, number] | null {
  // 排版未改变的原文可逐字定位，保留首尾标点、符号和非 BMP 字符。
  if (position && quote && shown === position.original && position.start >= 0) {
    const chars = Array.from(shown);
    if (position.end <= chars.length && chars.slice(position.start,position.end).join('') === quote) {
      const at = chars.slice(0,position.start).join('').length;
      return [at,at + quote.length];
    }
  }
  const page = flatten(shown, LETTERS);
  const { flat } = flatten(quote, LETTERS);
  if (!flat) return null;
  const nth = position ? occurrence(flat, position) : 0;
  let start = -1;
  for (let index = 0; index <= nth; index++) {
    start = page.flat.indexOf(flat, start + 1);
    if (start < 0) return null;
  }
  if (start < 0) return null;
  const end = page.at[start + flat.length - 1];
  return [page.at[start], end + ((shown.codePointAt(end) ?? 0) > 0xffff ? 2 : 1)];
}

const textsIn = (node: Node): Text[] => (node instanceof Text ? [node] : Array.from(node.childNodes).flatMap(textsIn));

/** 在一条消息里找到那句话。公式之类排版后对不上的，返回空，由整条消息来提示。 */
export function rangeOf(article: Element, quote: string, position?: Position): Range | null {
  const parts = Array.from(article.querySelectorAll('.markdown'));
  const texts = parts.length ? parts.flatMap(textsIn) : textsIn(article);
  const found = findQuote(texts.map((text) => text.data).join(''), quote, position);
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
