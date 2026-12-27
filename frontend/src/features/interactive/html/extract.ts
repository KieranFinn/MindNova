/** 仅识别回答中的页面边界。绝不在应用文档中解析、插入或执行模型提供的标记。 */
export type AnswerPiece =
  | { type: 'text'; at: number; text: string }
  | { type: 'html'; at: number; source: string; title?: string }
  | { type: 'waiting'; at: number };

type Language = 'html' | 'css' | 'js' | 'module';
type Block = { at: number; end: number; language: Language; code: string; file?: string };
type Page = { at: number; end: number; html: string; styles: string[]; scripts: string[]; files: Set<string> };

const ROOT = /^(?:html|body|svg|main|section|article|header|footer|aside|div|nav|form|button|input|textarea|fieldset|select|label|output|canvas|details|dialog|table|ul|ol|menu|figure|picture|img|audio|video|h[1-6]|p|progress|meter|script)$/;
const METADATA = /^(?:head|meta|title|link|style|template)$/;
const INLINE = /^(?:a|span|em|strong|small|br|hr|i|b|code|pre|sub|sup)$/;
const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/;
const RAW = /^(?:script|style|textarea|title)$/;
const HTML = /<(?:!doctype\s+html\b|[a-z][\w:-]*(?=[\s/>]))/i;
const DOCUMENT = /^(?:<!doctype\s+html\b|<html(?=[\s/>]))/i;

function languageOf(info: string): Language | undefined {
  const tag = info.trim().toLowerCase().replace(/^(?:language-|lang=|\{\.?)/, '').split(/[\s}:,;+]/, 1)[0];
  if (/^(?:html5?|htm|xhtml|text\/html|svg|image\/svg|[\w.-]+\.html?)$/.test(tag)) return 'html';
  if (/^(?:css|text\/css|[\w.-]+\.css)$/.test(tag)) return 'css';
  if (/^(?:javascript|js|es6|text\/javascript|[\w.-]+\.js)$/.test(tag)) return 'js';
  if (/^(?:mjs|module|[\w.-]+\.mjs)$/.test(tag)) return 'module';
}

function fileName(label: string) {
  return /(?:^|[（(\s=\x60"'*])(?:\.\/)?([\w.-]+\.(?:css|m?js))(?=$|[）)\s\x60"'*：:])/i.exec(label)?.[1];
}

function nextLine(text: string, offset: number) {
  return offset + (text[offset] === '\r' ? text[offset + 1] === '\n' ? 2 : 1 : text[offset] === '\n' ? 1 : 0);
}

function space(text: string, offset: number) {
  while (offset < text.length && /\s/.test(text[offset])) offset++;
  return offset;
}

/** 属性值中的大于号不能截断标签。标签查找始终从当前位置继续。 */
function tagEnd(text: string, offset: number) {
  let quote = '';
  for (let i = offset; i < text.length; i++) {
    const ch = text[i];
    if (quote) { if (quote === ch) quote = ''; }
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') return i + 1;
    else if (ch === '<') return -1;
  }
  return -1;
}

function rawEnd(text: string, at: number, tag: string) {
  // tag 只取 RAW 中的固定名称。脚本或样式里的 HTML 模板不能被误认为外层文档的结束。
  const close = new RegExp('</' + tag + '\\s*>', 'ig');
  close.lastIndex = at;
  return close.exec(text) ? close.lastIndex : -1;
}

/** 扫描一个独立元素，处理嵌套同名标签、注释、SVG 自闭合以及脚本中的 HTML 字符串。 */
function elementEnd(text: string, start: number, name: string): number {
  const open = tagEnd(text, start + name.length + 1);
  if (open < 0 || VOID.test(name) || text[open - 2] === '/') return open;
  if (RAW.test(name)) return rawEnd(text, open, name);
  let depth = 1;
  const tag = /<(\/?)([a-z][\w:-]*)(?=[\s/>])/iy;
  for (let pos = open; pos < text.length;) {
    const begin = text.indexOf('<', pos);
    if (begin < 0) break;
    if (text.startsWith('<!--', begin)) {
      const stop = text.indexOf('-->', begin + 4);
      if (stop < 0) return -1;
      pos = stop + 3;
      continue;
    }
    tag.lastIndex = begin;
    const found = tag.exec(text);
    if (!found) { pos = begin + 1; continue; }
    const end = tagEnd(text, tag.lastIndex);
    if (end < 0) { pos = tag.lastIndex; continue; }
    const next = found[2].toLowerCase();
    pos = end;
    if (found[1]) {
      if (next === name && --depth === 0) return end;
    } else if (text[end - 2] !== '/') {
      if (RAW.test(next)) {
        pos = rawEnd(text, end, next);
        if (pos < 0) break;
      } else if (next === name) depth++;
    }
  }
  return -1;
}

/** 无围栏时仅识别独立行开头的完整文档或独立组件，避免把文字里的行内标签拆走。 */
function bare(text: string, start: number): number {
  let pos = start;
  const doctype = /^<!doctype\s+html\b/i.test(text.slice(start, start + 40));
  if (doctype || text.startsWith('<?xml ', start)) {
    const end = tagEnd(text, start + 2);
    if (end < 0) return -1;
    pos = space(text, end);
  }
  const root = /<([a-z][\w:-]*)(?=[\s/>])/iy;
  let last = 0;
  let visible = false;
  for (;;) {
    if (text.startsWith('<!--', pos)) {
      const end = text.indexOf('-->', pos + 4);
      if (end < 0) break;
      pos = space(text, end + 3);
      continue;
    }
    root.lastIndex = pos;
    const open = root.exec(text);
    if (!open) break;
    const name = open[1].toLowerCase();
    if (last && name === 'html') break;
    if (!ROOT.test(name) && !METADATA.test(name) && !(last && INLINE.test(name))) break;
    const end = elementEnd(text, pos, name);
    if (end < 0) return -1;
    if (!METADATA.test(name)) visible = true;
    last = end;
    if (name === 'html' || name === 'body') break;
    pos = space(text, end);
  }
  return visible ? last : doctype ? -1 : 0;
}

function isPage(code: string, explicit: boolean) {
  const body = code.trim();
  if (!body || !HTML.test(body)) return false;
  if (explicit && (!DOCUMENT.test(body) || /<\/body\s*>\s*$/i.test(body))) return true;
  const end = bare(body, 0);
  return end > 0 && (explicit || !body.slice(end).trim());
}

function scan(text: string, streaming: boolean) {
  const blocks: Block[] = [];
  const begin = /^ {0,3}(?:(\x60{3,}|~{3,})([^\r\n]*)|<)|[：:][ \t]*<(?=!doctype\s+html\b)/gim;
  const close = /^ {0,3}(\x60{3,}|~{3,})[ \t]*$/gm;
  for (let match; (match = begin.exec(text));) {
    const mark = match[1];
    if (!mark) {
      const at = begin.lastIndex - 1;
      const end = bare(text, at);
      if (end < 0) {
        if (streaming) {
          blocks.push({ at, end: text.length, language: 'html', code: '' });
          break;
        }
        // 不用每个未闭合的子标签从头扫描剩下的文档，围栏内的独立页面仍照常处理。
        const fence = /^ {0,3}(?:\x60{3,}|~{3,})/gm;
        fence.lastIndex = begin.lastIndex;
        begin.lastIndex = fence.exec(text)?.index ?? text.length;
        continue;
      }
      if (end) {
        // 一行里的普通标签示例仍按 Markdown 排版，完整页面可以紧跟一段说明。
        if (!DOCUMENT.test(text.slice(at, at + 40)) && !/^[ \t]*(?:[\r\n]|$)/.test(text.slice(end))) continue;
        blocks.push({ at, end, language: 'html', code: streaming ? '' : text.slice(at, end) });
        begin.lastIndex = end;
      }
      continue;
    }
    const info = match[2].trim();
    if (mark[0] === '\x60' && info.includes('\x60')) continue;
    const body = nextLine(text, begin.lastIndex);
    const lang = languageOf(info);
    close.lastIndex = body;
    let stop: RegExpExecArray | null;
    do { stop = close.exec(text); } while (stop && (mark[0] !== stop[1][0] || mark.length > stop[1].length));
    if (!stop) {
      // 模型完整写完文档但漏了 Markdown 收尾时，仍能恢复已有的独立页面。
      if (!streaming && (!info || lang === 'html')) {
        const code = text.slice(body);
        if (DOCUMENT.test(code.trimStart()) && /<\/(?:html|body)\s*>\s*$/i.test(code)) {
          blocks.push({ at: match.index, end: text.length, language: 'html', code });
        }
      }
      if (streaming && (lang || (!info && text[space(text, body)] === '<'))) {
        blocks.push({ at: match.index, end: text.length, language: lang ?? 'html', code: '' });
      }
      break;
    }
    begin.lastIndex = close.lastIndex;
    // 已标成其他语言的代码即使包含整页字符串，也只作为代码展示。
    if (!lang && info && !/^xml$/i.test(info)) continue;
    const code = text.slice(body, stop.index);
    if (!lang && info && !/^(?:<\?xml[^>]*>\s*)?<svg\b/i.test(code.trimStart())) continue;
    if (!streaming && !code.trim()) continue;
    if (!lang && !isPage(code, false)) continue;
    if (lang === 'html' && !streaming && !isPage(code, true)) continue;
    blocks.push({ at: match.index, end: begin.lastIndex, language: lang ?? 'html', code: streaming ? '' : code, file: fileName(info) });
  }
  return blocks;
}

/** 仅将同一页相邻的 CSS / JS 围栏拼入对应页面。跨说明段落的其它程序保持原样。 */
function pages(text: string, blocks: Block[]) {
  const result: Page[] = [];
  let current: Page | undefined;
  let pending: Block[] = [];
  let last = 0;
  function attach(page: Page, item: Block) {
    if (item.file && /\.css$/i.test(item.file) === (item.language === 'css')) page.files.add(item.file);
    if (item.language === 'css') {
      page.styles.push('<style>\n' + item.code.replace(/<\/style\b/gi, '<\\/style') + '\n</style>');
    } else {
      const open = item.language === 'module' ? '<script type="module">' : '<script>';
      page.scripts.push(open + '\n' + item.code.replace(/<\/script\b/gi, '<\\/script') + '\n</script>');
    }
    page.at = Math.min(item.at, page.at);
    page.end = Math.max(item.end, page.end);
  }
  for (const block of blocks) {
    const gap = text.slice(last, block.at).trim();
    if (gap && !companionLabel(gap)) {
      current = undefined; pending = [];
    } else if (gap && !block.file) {
      block.file = fileName(gap);
    }
    if (block.language === 'html') {
      current = { at: block.at, end: block.end, html: block.code, styles: [], scripts: [], files: new Set() };
      result.push(current);
      for (const item of pending) attach(current, item);
      pending = [];
    } else if (current) attach(current, block);
    else pending.push(block);
    last = block.end;
  }
  return result;
}

function companionLabel(gap: string) {
  if (gap.length > 80 || /[\r\n]/.test(gap)) return false;
  const name = gap.replace(/^(?:#{1,6}\s*)?(?:\d+[.)、]\s*)?/, '').replace(/[*_\x60：:\s]/g, '');
  return /^(?:(?:html|css|js|javascript)(?:结构|样式|逻辑|脚本|代码)?(?:[（(][\w.-]+\.(?:html?|css|m?js)[）)])?|[\w.-]+\.(?:html?|css|m?js))$/i.test(name);
}

function before(source: string, offset: number, fragments: string[]) {
  return source.slice(0, offset) + '\n' + fragments.join('\n') + '\n' + source.slice(offset);
}

/** 只去掉已由相邻围栏提供的同名本地引用。跳过注释和脚本正文，不替换字符串里的 HTML。 */
function omitProvidedLinks(html: string, files: Set<string>) {
  if (!files.size) return html;
  const tag = /<(!--|[a-z][\w:-]*(?=[\s/>]))/gi;
  let saved = 0, out = '';
  for (let match; (match = tag.exec(html));) {
    const name = match[1].toLowerCase();
    if (name === '!--') {
      const stop = html.indexOf('-->', tag.lastIndex);
      if (stop < 0) break;
      tag.lastIndex = stop + 3;
      continue;
    }
    const end = tagEnd(html, tag.lastIndex);
    if (end < 0) break;
    const open = html.slice(tag.lastIndex, end);
    tag.lastIndex = RAW.test(name) ? rawEnd(html, end, name) : end;
    if (tag.lastIndex < 0) break;
    if (name !== 'link' && name !== 'script') continue;
    const attrs = new Map<string, string>();
    for (const attr of open.matchAll(/\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+)))?/g)) {
      attrs.set(attr[1].toLowerCase(), attr[2] ?? attr[3] ?? attr[4] ?? '');
    }
    if (name === 'link' && attrs.get('rel')?.toLowerCase() !== 'stylesheet') continue;
    const file = attrs.get(name === 'link' ? 'href' : 'src')?.replace(/^\.\//, '');
    if (!file || !files.has(file) || /\.css$/i.test(file) !== (name === 'link')) continue;
    if (name === 'script' && !/^\s*<\/script\s*>$/i.test(html.slice(end, tag.lastIndex))) continue;
    out += html.slice(saved, match.index);
    saved = tag.lastIndex;
  }
  return out + html.slice(saved);
}

function combine({ html, styles, scripts, files }: Page) {
  if (!styles.length && !scripts.length) return html;
  html = omitProvidedLinks(html, files);
  const lower = html.replace(/[A-Z]/g, letter => letter.toLowerCase());
  const body = lower.lastIndexOf('</body');
  const end = lower.lastIndexOf('</html');
  let source = scripts.length ? before(html, body >= 0 ? body : end >= 0 ? end : html.length, scripts) : html;
  if (styles.length) {
    const head = lower.indexOf('</head');
    const open = lower.indexOf('<body');
    source = before(source, head >= 0 ? head : open >= 0 ? open : 0, styles);
  }
  return source;
}

/** 每段以原文位置作为 React 标识。先将流中的代码折为一行，只有完整回答才可交给隔离播放器。 */
export function extractHtml(text: string, streaming: boolean): AnswerPiece[] {
  if (!text.includes('<') && !/^ {0,3}(?:\x60{3,}|~{3,})[ \t]*(?:html?|svg)/im.test(text)) {
    return [{ type: 'text', at: 0, text }];
  }
  const blocks = scan(text, streaming);
  const parts: AnswerPiece[] = [];
  let cursor = 0;
  const prose = (end: number) => {
    const span = text.slice(cursor, end);
    if (span.trim()) parts.push({ type: 'text', at: cursor, text: span });
  };
  for (const page of pages(text, blocks)) {
    prose(page.at);
    if (streaming) {
      parts.push({ type: 'waiting', at: page.at });
    } else {
      const source = combine(page);
      const title = /<title(?:\s[^>]*)?>([^<]{1,120})<\/title\s*>/i.exec(source)?.[1].trim();
      parts.push({ type: 'html', at: page.at, source, title });
    }
    cursor = page.end;
  }
  prose(text.length);
  return parts;
}
