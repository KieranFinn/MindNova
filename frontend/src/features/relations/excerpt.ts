import { findWord, flatten } from '../../shared/text.ts';

export interface Piece { text: string; hit: boolean }

/** 一段最多显示这么多字，太长就只留共有的词附近。 */
const MAX = 90;
const BEFORE = 20;

/** 把一句原话切成“共有的词”和其余部分；没有的部分用省略号表示。 */
export function excerpt(quote: string, words: string[], max = MAX): Piece[] {
  const { flat, at } = flatten(quote);
  const hits = words
    .flatMap((word) => findWord(flat, word))
    .map(([start, end]) => [at[start], at[end]] as const)
    .sort((a, b) => a[0] - b[0]);
  // 按字数而不是编码长度算，表情符号才不会被切成两半
  const characters = Array.from(quote);
  let from = 0;
  let to = quote.length;
  if (characters.length > max) {
    const first = hits[0] ? Array.from(quote.slice(0, hits[0][0])).length : 0;
    const start = Math.max(0, Math.min(first - BEFORE, characters.length - max));
    from = characters.slice(0, start).join('').length;
    to = from + characters.slice(start, start + max).join('').length;
  }
  const pieces: Piece[] = [];
  const add = (text: string, hit: boolean) => { if (text) pieces.push({ text, hit }); };
  let cursor = from;
  if (from > 0) add('…', false);
  for (const [start, end] of hits) {
    if (end <= cursor || start >= to) continue;
    add(quote.slice(cursor, Math.max(cursor, start)), false);
    add(quote.slice(Math.max(cursor, start), Math.min(end, to)), true);
    cursor = Math.min(end, to);
  }
  add(quote.slice(cursor, to), false);
  if (to < quote.length) add('…', false);
  return pieces;
}
