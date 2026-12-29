import { ApiError, getCapsules, getLayout, getMessages, getNodes, getRegions, type MessageHit } from '../../shared/api';
import type { ConversationNode, EvidenceSpan, LayoutPosition, Message, Region } from '../../shared/types';
import { settled } from '../../shared/pending';

export type SearchTarget = {
  node: ConversationNode;
  messageId: string;
  quote: string;
  span: EvidenceSpan;
  messages: Message[];
  region?: { id:string; regions: Region[]; nodes:ConversationNode[]; positions:LayoutPosition[] };
};

export const unavailable = '这条结果已移动、修改或删除，请重新查找。';

/** 点击才读取正文。先核对归属、消息和原文，再一次性交给工作区，不先跳到别的根节点。 */
export async function readTarget(hit:MessageHit, signal:AbortSignal): Promise<SearchTarget> {
  const { regionId, nodeId, nodeCreatedAt, messageId, role, seq, start, match, before, after } = hit;
  const missing = () => new ApiError(unavailable,404);
  await settled();
  signal.throwIfAborted();
  let region: SearchTarget['region'];
  let node: ConversationNode | undefined;
  if (regionId) {
    const [regions, nodes, positions] = await Promise.all([
      getRegions(signal), getNodes(regionId,signal), getLayout(regionId,signal),
    ]);
    if (!regions.some(r=>r.id===regionId)) throw missing();
    node = nodes.find(row=>row.id===nodeId);
    region = { id:regionId, regions, nodes, positions };
  } else {
    node = (await getCapsules(signal)).find(row=>row.id===nodeId);
  }
  if (!node || node.createdAt!==nodeCreatedAt || node.regionId!==(regionId ?? 'capsules')) throw missing();
  const messages = await getMessages(nodeId,node.regionId,signal);
  const message = messages.find(m=>m.id===messageId && m.nodeId===nodeId && m.seq===seq && m.role===role);
  if (!message?.revision || !['completed','interrupted'].includes(message.status)) throw missing();
  const end = start + Array.from(match).length;
  const snippet = Array.from(message.content).slice(start-Array.from(before).length,end+Array.from(after).length);
  if (snippet.join('')!==before+match+after) throw missing();
  return {node,region,messageId,quote:match,messages,span:{start,end,revision:message.revision}};
}
