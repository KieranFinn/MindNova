/** 标题上限由后端规定；按字符截断，不会把表情切成半个。 */
export const TITLE_LIMIT = 20;

export const shortTitle = (text: string) =>
  Array.from(text.replace(/\s+/g, ' ').trim()).slice(0, TITLE_LIMIT).join('').trim();

export const quote = (text: string) =>
  `${text.trim().split('\n').map((line) => `> ${line}`).join('\n')}\n\n`;

/** Markdown 会把单个换行并成空格；行尾加两个空格，换行就保住了。 */
export const hardBreaks = (text: string) => text.replace(/([^\n])\n(?!\n)/g, '$1  \n');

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
