import type { RootContent } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified, type PluggableList } from 'unified';

// 缩进代码和相邻列表会相互影响。只有带围栏的代码才能在这里直接切开。
function indented(node: RootContent, text: string) {
  return node.type === 'code' && !/^ {0,3}(?:\x60{3}|~{3})/.test(text.slice(node.position?.start.offset));
}

/** 页面只缓存完整的原文块，语法树用完即释放。 */
export class MarkdownStream {
  private readonly parser;
  private source = '';
  private offset = 0;
  private fixed: string[] = [];

  constructor(plugins: PluggableList = []) {
    this.parser = unified().use(remarkParse).use(remarkGfm).use(plugins).freeze();
  }

  read(source: string): string[] {
    // 后置链接定义和脚注能改变任意早先的段落。BOM 也可能改变分段后的解析位置。
    const whole = source.includes(']:') || source.includes('\uFEFF');
    // 公式转写、回退或重试都可能改写已显示的前缀。
    if (whole || !source.startsWith(this.source)) {
      this.source = '';
      this.offset = 0;
      this.fixed = [];
    }
    if (whole) return [source];
    const check = this.source.endsWith('\n') || source.includes('\n', this.source.length);
    this.source = source;
    if (check) this.split(source.slice(this.offset));
    return [...this.fixed, source.slice(this.offset)];
  }

  private split(tail: string) {
    if (!/\n[ \t\r]*\n[ \t]*\S/.test(tail)) return;
    const nodes = this.parser.parse(tail).children;
    let from = 0;
    // 仅在顶层块之间的空行切开。半截表格分隔行会改变上一行的含义，
    // 列表项即使隔着空行也可能合并，须等下一行完整。
    for (let i = 1; i < nodes.length; i++) {
      const start = nodes[i].position?.start.offset;
      const end = nodes[i - 1].position?.end.offset;
      if (start === undefined || end === undefined) continue;
      const line = tail.lastIndexOf('\n', start - 1) + 1;
      if (line <= end || !/\n[ \t\r]*\n/.test(tail.slice(end, line))) continue;
      if (indented(nodes[i - 1], tail) || indented(nodes[i], tail)) continue;
      if (nodes[i - 1].type === 'list' && tail.indexOf('\n', start) < 0) continue;
      this.fixed.push(tail.slice(from, line));
      from = line;
    }
    this.offset += from;
  }
}
