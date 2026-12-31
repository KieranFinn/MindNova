import type { ConversationNode } from '../../shared/types';

// 只记这个窗口最近展示的编号和轮数，不把浏览行为放进模型上下文。
const last = new Map<string, { round:number; id:string; closed:boolean }>();
const scope = (node:ConversationNode) => JSON.stringify([node.regionId,node.id,node.adoptionVersion]);

export function ready(node:ConversationNode, id?:string, ahead = 0) {
  const row = last.get(scope(node));
  if (!row || node.rounds < row.round) return true;
  if (row.id === id) return !row.closed;
  return node.rounds + ahead - row.round >= 3;
}

export function mark(node:ConversationNode, id:string, closed = false) {
  const key = scope(node);
  if (last.get(key)?.id === id) {
    if (closed) last.get(key)!.closed = true;
    return;
  }
  last.delete(key);
  last.set(key,{round:node.rounds,id,closed});
  if (last.size > 128) last.delete(last.keys().next().value!);
}
