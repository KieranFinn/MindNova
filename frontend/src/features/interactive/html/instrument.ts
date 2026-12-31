import { parse } from '@babel/parser';
import type { Node } from '@babel/types';

type Syntax = {
  type: string;
  start: number;
  end: number;
  body?: Syntax;
  directives?: Syntax[];
};

const loops = new Set(['ForStatement', 'ForInStatement', 'ForOfStatement', 'DoWhileStatement', 'WhileStatement']);
const functions = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'ObjectMethod',
  'ClassMethod', 'ClassPrivateMethod']);

const tones = new Set(['ink','muted','bg','card','line','soft','accent','accentSoft','onAccent','second','warm','danger']);
function paletteCall(node?: Node | null) {
  if (node?.type !== 'CallExpression' || node.arguments.length) return false;
  const callee = node.callee;
  return callee.type === 'MemberExpression' && !callee.computed && callee.object.type === 'Identifier'
    && callee.object.name === 'MN' && callee.property.type === 'Identifier' && callee.property.name === 'colors';
}

// 主题页偶尔把绘制函数内的调色板用在同级辅助函数。只识别 MN.colors() 和直接返回它的无参函数，
// 仅为已知色名补缺省取色。保留局部变量和函数入参，不向 window 添加调色板别名。
class PaletteReads {
  private getters = new Set<string>();
  private bindings: [string,string | null][] = [];
  private reads: [number, number, string][] = [];
  collect(node: Node) {
    if (node.type === 'FunctionDeclaration' && node.id && !node.params.length && node.body.body.length === 1) {
      const stmt = node.body.body[0];
      if (stmt.type === 'ReturnStatement' && paletteCall(stmt.argument)) this.getters.add(node.id.name);
    } else if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' &&
      node.init?.type === 'CallExpression' && !node.init.arguments.length) {
      if (paletteCall(node.init)) this.bindings.push([node.id.name, null]);
      else if (node.init.callee.type === 'Identifier') this.bindings.push([node.id.name, node.init.callee.name]);
    } else if (node.type === 'MemberExpression' && !node.computed && node.object.type === 'Identifier'
      && node.property.type === 'Identifier' && tones.has(node.property.name)
      && node.object.start != null && node.object.end != null && /^[A-Za-z_$][\w$]{0,47}$/.test(node.object.name)) {
      this.reads.push([node.object.start, node.object.end, node.object.name]);
    }
  }
  apply(insert: (at:number, value:string, closing?:boolean) => void) {
    const names = new Set(this.bindings.filter(([,fn]) => !fn || this.getters.has(fn)).map(([name]) => name));
    for (const [start, end, name] of this.reads) {
      if (!names.has(name)) continue;
      insert(start, "(typeof " + name + "==='undefined'?MN.colors():");
      insert(end, ')', true);
    }
  }
}

/**
 * 只改语法树指明的位置。保留全局作用域、this、指令序言和事件处理器的返回值。
 * 这是防止生成错误卡住输入的计算预算。页面的权限边界由独立来源、沙箱和响应头负责。
 */
export function instrument(source: string, guard: string, kind: 'handler' | 'module' | 'script', themed = false) {
  if (!source.trim()) return source;
  const tree = parse(source, {
    sourceType: kind === 'module' ? 'module' : 'script',
    allowReturnOutsideFunction: kind === 'handler', attachComment: false, createParenthesizedExpressions: true,
  });
  const pending: unknown[] = [tree.program];
  const palette = themed && kind !== 'handler' ? new PaletteReads() : null;
  const changes = new Map<number, string>();
  const insert = (at: number, value: string, closing = false) => {
    const prev = changes.get(at) ?? '';
    changes.set(at, closing ? value + prev : prev + value);
  };
  const check = guard + '();';
  let size = 0;
  while (pending.length) {
    const candidate = pending.pop();
    if (!candidate || typeof candidate !== 'object' || !('type' in candidate)) continue;
    const node = candidate as Syntax;
    palette?.collect(candidate as Node);
    if (++size > 75000 || changes.size > 6000) throw new RangeError('script');
    const body = node.body;
    if (body && (loops.has(node.type) || functions.has(node.type))) {
      if (body.type === 'BlockStatement') {
        const ds = body.directives;
        if (ds?.length) insert(ds[ds.length - 1].end, ';' + check);
        else insert(body.start + 1, check);
      } else if (node.type === 'ArrowFunctionExpression') {
        insert(body.start, '(' + guard + '(),');
        insert(body.end, ')', true);
      } else {
        insert(body.start, '{' + check);
        insert(body.end, '}', true);
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === 'loc' || key === 'extra' || !child || typeof child !== 'object') continue;
      if (Array.isArray(child)) {
        for (const nested of child) if (nested && typeof nested === 'object') pending.push(nested);
      } else pending.push(child);
    }
  }
  palette?.apply(insert);
  if (changes.size > 6000) throw new RangeError('script');
  let last = 0, result = '';
  for (const at of [...changes.keys()].sort((a, b) => a - b)) {
    result += source.slice(last, at) + changes.get(at);
    last = at;
  }
  return result + source.slice(last);
}
