/** 逐词保留相同片段。在图解与答题对照里只强调发生变化的部分。 */
export function changedTokens(pair: [string,string]) {
  const tokenize = (text: string) => text.match(/[A-Za-z0-9_]+|\s+|./gu) ?? [];
  const a = tokenize(pair[0]), b = tokenize(pair[1]);
  const m = a.length, n = b.length;
  const lengths = Array.from({length:m+1},()=>new Uint16Array(n+1));
  for (let i=m-1;i>=0;i--) for (let j=n-1;j>=0;j--) {
    lengths[i][j] = a[i] === b[j] ? lengths[i+1][j+1]+1 : Math.max(lengths[i+1][j],lengths[i][j+1]);
  }
  const keep = [new Set<number>(),new Set<number>()];
  for (let i=0,j=0;i<m && j<n;) {
    if (a[i]===b[j]) { keep[0].add(i++); keep[1].add(j++); }
    else if (lengths[i+1][j]>=lengths[i][j+1]) i++;
    else j++;
  }
  return [a,b].map((tokens,side) => {
    const runs: {changed:boolean; text:string}[] = [];
    tokens.forEach((text,i)=>{
      const changed = !keep[side].has(i);
      const last = runs[runs.length-1];
      if (last && last.changed===changed) last.text += text;
      else runs.push({ changed,text });
    });
    return runs;
  });
}

/** 在原始文字上标记本步实际使用的证据。优先选完整词，不误把短词标进另一个词。 */
export function highlightClue(target:HTMLElement, text:string, clue:string) {
  if (!clue || target.dataset.clue===clue) return;
  target.dataset.clue = clue;
  const normalized = (s:string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
  const keyword = normalized(clue);
  const begin:number[] = [], end:number[] = [];
  let compact = '', offset = 0;
  for (const letter of text) {
    const cooked = normalized(letter);
    compact += cooked;
    for (let j=0;j<cooked.length;j++) { begin.push(offset);end.push(offset+letter.length); }
    offset += letter.length;
  }
  const part = (a:string,b:string)=>/[a-z0-9_]/i.test(a) && /[a-z0-9_]/i.test(b);
  if (keyword) {
    for (let i=compact.indexOf(keyword); i>=0; i=compact.indexOf(keyword,i+1)) {
      const from = begin[i], to = end[i+keyword.length-1];
      if (part(text.charAt(from-1),text.charAt(from)) || part(text.charAt(to-1),text.charAt(to))) continue;
      const mark = target.ownerDocument.createElement('mark');
      mark.textContent=text.slice(from,to);
      target.replaceChildren(text.slice(0,from),mark,text.slice(to));
      return;
    }
  }
  target.textContent=text;
}
