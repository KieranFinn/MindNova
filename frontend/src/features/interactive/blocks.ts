import { INLINE_SLOTS } from './slots.ts';

/** 只记录历史围栏位置。任何聊天文本都不能传给三维播放器。 */
export type Part =
  | { type: 'text'; text: string }
  | { type: 'pending' | 'saved' | 'patch' | 'invalid'; slot: number };

const opener = /^ {0,3}(\x60{3,}|~{3,})(.*)$/;
const closer = /^ {0,3}(\x60{3,}|~{3,})[ \t]*$/;
const pendingStart = /^ {0,3}\x60{1,}[ \t]*([a-zA-Z]*)[ \t]*$/;
function finish(slot:number, body:string): Part {
  const patch = /"kind"\s*:\s*"patch"/.test(body.slice(0,1024));
  return {type:patch?'patch':'saved',slot};
}

type Fence = { mark: string; body: number; interactive: boolean };

/** 逐行消化新增的 delta，已闭合的片段不再解析。可被 React 中断后用旧快照重新调用。 */
export class Blocks {
  private text = '';
  private offset = 0;
  private cursor = 0;
  private plain = 0;
  private slot = 0;
  private fence?: Fence;
  private parts: Part[] = [];

  private line(line: string, end: number) {
    const fence = this.fence;
    if (fence) {
      const close = closer.exec(line);
      if (!close || close[1][0] !== fence.mark[0] || close[1].length < fence.mark.length) return;
      if (fence.interactive) {
        if (this.slot < INLINE_SLOTS) this.parts.push(finish(this.slot, this.text.slice(fence.body, this.offset).trim()));
        this.slot++;
        this.plain = end;
      }
      this.fence = undefined;
      return;
    }
    const found = opener.exec(line);
    if (!found || (found[1][0] === '\x60' && found[2].includes('\x60'))) return;
    const interactive = found[1][0] === '\x60' && /^[ \t]*mindnova[ \t]*$/i.test(found[2]);
    this.fence = { mark: found[1], body: end, interactive };
    if (interactive) {
      const text = this.text.slice(this.plain, this.offset);
      if (text.trim()) this.parts.push({ type: 'text', text });
      this.plain = end;
    }
  }

  read(text: string, streaming: boolean): Part[] {
    if (text.length < this.text.length || !text.startsWith(this.text)) {
      this.text = '';
      this.plain = this.cursor = this.offset = this.slot = 0;
      this.parts = [];
      this.fence = undefined;
    }
    this.text = text;
    for (; this.cursor < text.length; this.cursor++) {
      const ch = text[this.cursor];
      if (ch !== '\n' && ch !== '\r') continue;
      if (ch === '\r' && streaming && this.cursor + 1 === text.length) break;
      const line = text.slice(this.offset, this.cursor);
      if (ch === '\r' && text[this.cursor + 1] === '\n') this.cursor++;
      this.line(line, this.cursor + 1);
      this.offset = this.cursor + 1;
    }
    const tail = text.slice(this.offset);
    if (!streaming && tail.length) {
      this.line(tail, text.length);
      this.offset = text.length;
    }
    const out = this.parts.slice();
    if (this.fence?.interactive) {
      if (this.slot >= INLINE_SLOTS) return out;
      const mark = this.fence.mark;
      // 最后的闭合行尚未收到换行也可预览。下一段若证实还未闭合，就回到占位。
      if (streaming && closer.exec(tail)?.[1].startsWith(mark)) {
        out.push(finish(this.slot, text.slice(this.fence.body, this.offset).trim()));
      } else if (streaming) {
        out.push({ type: 'pending', slot: this.slot });
      } else out.push({ type: 'invalid', slot: this.slot });
      return out;
    }
    const partial = streaming && !this.fence ? pendingStart.exec(tail) : null;
    const hide = partial && 'mindnova'.startsWith(partial[1].toLowerCase());
    const rest = text.slice(this.plain, hide ? this.offset : text.length);
    if (rest.trim()) out.push({ type: 'text', text: rest });
    return out;
  }
}
