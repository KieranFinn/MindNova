/** 标题上限由后端规定；按字符截断，不会把表情切成半个。 */
export const TITLE_LIMIT = 20;

export const shortTitle = (text: string) =>
  Array.from(text.replace(/\s+/g, ' ').trim()).slice(0, TITLE_LIMIT).join('').trim();

export const quote = (text: string) =>
  `${text.trim().split('\n').map((line) => `> ${line}`).join('\n')}\n\n`;

/** Markdown 会把单个换行并成空格；行尾加两个空格，换行就保住了。 */
export const hardBreaks = (text: string) => text.replace(/([^\n])\n(?!\n)/g, '$1  \n');

/**
 * 统一全角半角和大小写再比，和后台的规则一样。at 是每个字在原文里的位置，末尾多一项是原文的长度。
 * 给了 keep，就只留下符合的字。
 */
export function flatten(text: string, keep?: RegExp): { flat: string; at: number[] } {
  let flat = '';
  const at: number[] = [];
  let index = 0;
  for (const character of text) {
    for (const item of character.normalize('NFKC').toLowerCase()) {
      if (keep && !keep.test(item)) continue;
      flat += item;
      for (let unit = 0; unit < item.length; unit += 1) at.push(index);
    }
    index += character.length;
  }
  at.push(text.length);
  return { flat, at };
}

/** 一个词出现的所有位置。 */
export function findWord(text: string, word: string): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  for (let start = text.indexOf(word); word && start >= 0; start = text.indexOf(word, start + word.length)) {
    found.push([start, start + word.length]);
  }
  return found;
}

const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g;

/**
 * 把模型常用的 \( \) 和 \[ \] 换成渲染器认识的 $ 写法。
 * 代码里的反斜杠原样保留；独占一行的公式拆成三行，才会按居中公式显示。
 */
export function normalizeMath(text: string): string {
  return text.split(CODE).map((part, index) => (index % 2 ? part : convert(part))).join('');
}

function convert(text: string): string {
  return text
    .replace(/^([ \t]*)(?:\\\[|\$\$)[ \t]*([^\n]+?)[ \t]*(?:\\\]|\$\$)[ \t]*$/gm, (_, indent, body) =>
      `${indent}$$\n${indent}${body}\n${indent}$$`)
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, body) => `$$${body}$$`)
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, body) => `$${body.trim()}$`);
}
