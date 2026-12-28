function quoted(input: string) {
  const match = /^(?:"([^"]+)"|“([^”]+)”)$/u.exec(input);
  return match?.[1] || match?.[2];
}

/** 仅匹配同一条资料中的字面文本，不以相邻记录或其他分支补齐查询。 */
export function materialQuery(query: string) {
  const input = query.trim().toLocaleLowerCase();
  const exact = quoted(input);
  const parts = exact ? [exact] : [...new Set(input.split(/\s+/u).filter(Boolean))];
  return (lowercase: string) => parts.every(part => lowercase.includes(part));
}

export function matchStart(text: string, keyword: string) {
  let offset = 0;
  if (keyword) {
    const content = text.toLocaleLowerCase();
    const phrase = content.indexOf(quoted(keyword) ?? keyword);
    // 优先显示完整短摘。跨句匹配时取最早命中的词，跳过只在类型或轮次中出现的词。
    const hits = phrase < 0 ? keyword.replace(/^["“]|["”]$/gu, '').split(/\s+/u)
      .filter(Boolean).map(word => content.indexOf(word)).filter(i => i >= 0) : [phrase];
    if (hits.length) offset = Math.max(0, Math.min(...hits) - 30);
  }
  if (offset > 0 && /[\uDC00-\uDFFF]/.test(text.charAt(offset))) offset--;
  return offset;
}

export function textEnd(text: string, end: number) {
  return /[\uDC00-\uDFFF]/.test(text.charAt(end)) ? end + 1 : end;
}

export function snippet(text: string, keyword: string, offset = matchStart(text, keyword)) {
  const end = textEnd(text, offset + 140);
  return (offset ? '…' : '') + text.slice(offset,end).replace(/\s+/gu,' ') + (end < text.length ? '…' : '');
}
