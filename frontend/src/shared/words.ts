/// <reference lib="es2022.intl" />

/** 保留原文、空白和标点，供标题折行、命名与词级对照共用。 */
const segmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('zh-Hans', { granularity: 'word' }) : null;
const han = /^\p{Script=Han}+$/u;
const single = /^\p{Script=Han}$/u;
const latin = /^[a-zA-Z0-9_]+$/;
const joiner = /^[-‐‑]$/;
const cached = new Map<string, string[]>();

export function words(text: string): string[] {
  const hit = cached.get(text);
  if (hit) return hit.slice();
  const raw = segmenter ? Array.from(segmenter.segment(text), item => item.segment)
    : text.match(/[\p{Script=Han}]{1,2}|[a-zA-Z0-9_]+|\s+|.\p{Mark}*/gu) ?? [];
  const result: string[] = [];
  for (let i=0; i<raw.length; i++) {
    let part = raw[i];
    if (latin.test(part)) {
      while (joiner.test(raw[i+1] ?? '') && latin.test(raw[i+2] ?? '')) {
        part += raw[i+1] + raw[i+2];
        i += 2;
      }
    } else if (han.test(part) && part.length <= 2 && single.test(raw[i+1] ?? '')) {
      // 部分系统会把短词的末字单独切开，收回孤字，同时避免一整句无法折行。
      part += raw[++i];
    }
    result.push(part);
  }
  if (text.length <= 80) {
    if (cached.size >= 384) cached.delete(cached.keys().next().value ?? '');
    cached.set(text, result.slice());
  }
  return result;
}

/** 优先完整短句，然后按词收束。单个超长标识符才按码点截短。 */
export function questionTitle(text: string, limit = 20) {
  const source = text.trim().replace(/\s+/g, ' ');
  const sentence = source.split(/[。？！!?；;]/, 1)[0].trim() || source;
  if (Array.from(sentence).length <= limit) return sentence;
  // 长问句常把背景放在前面，优先留下完整的疑问及其最近的限定条件。
  if (/[?？]/.test(source[sentence.length] ?? '')) {
    const parts = sentence.match(/[^，,：:]+[，,：:]?|[，,：:]/gu) ?? [sentence];
    let tail = '';
    for (let i=parts.length-1; i>=0; i--) {
      const next = parts[i]+tail;
      if (Array.from(next.trim()).length > limit) break;
      tail = next;
    }
    if (Array.from(tail.trim()).length >= Math.min(6, limit)) return tail.trim();
  }
  let title = '';
  for (const part of words(Array.from(sentence).slice(0, limit + 18).join(''))) {
    if (Array.from(title + part).length > limit) break;
    title += part;
  }
  return title.replace(/[，,。:：；、—\s]+$/u, '') || Array.from(sentence).slice(0,limit).join('');
}
