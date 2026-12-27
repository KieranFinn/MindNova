import { parse } from '@babel/parser';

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

/**
 * 只改语法树指明的位置。保留全局作用域、this、指令序言和事件处理器的返回值。
 * 这是防止生成错误卡住输入的计算预算。页面的权限边界由独立来源、沙箱和响应头负责。
 */
export function instrument(source: string, guard: string, kind: 'handler' | 'module' | 'script') {
  if (!source.trim()) return source;
  const tree = parse(source, {
    sourceType: kind === 'module' ? 'module' : 'script',
    allowReturnOutsideFunction: kind === 'handler', attachComment: false, createParenthesizedExpressions: true,
  });
  const pending: unknown[] = [tree.program];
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
  let last = 0, result = '';
  for (const at of [...changes.keys()].sort((a, b) => a - b)) {
    result += source.slice(last, at) + changes.get(at);
    last = at;
  }
  return result + source.slice(last);
}
