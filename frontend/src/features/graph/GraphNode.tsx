import { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { NODE_SIZE } from './layout';
import type { Entrance } from './stage';

export type TopicNode = Node<{
  title: string; rounds: number; knowledge: number; generating: boolean;
  /** 模型建议的方向，用户还没确认它和上层有关。 */
  virtual: boolean;
  groupSize?: number;
  /** 整个区域的起点。 */
  root: boolean;
  /** 怎么登场。只在第一次画出来时用。 */
  entrance: Entrance;
  /** 刚刚由虚转实。 */
  solid: boolean;
  /** 正在融合：来源只能看；还没写好的新节点也算。 */
  locked: boolean;
}, 'topic'>;

/** 聊了几轮就亮几个点，一眼看出哪里挖得深。再多也只画这么多，数字写在旁边。 */
const MOST_DOTS = 5;

/** 外面一层只管登场和退场，里面的卡片管平时的状态：状态变来变去，不会让登场再演一遍。 */
export const GraphNode = memo(function GraphNode({ data }: NodeProps<TopicNode>) {
  const state = [data.groupSize && 'topic-group', data.root && 'root', !data.rounds && 'untouched', data.solid && 'solidifying', data.locked && 'locked'];
  return (
    <>
      <Handle type="target" position={Position.Top} isConnectable={false} />
      <div className={`node-stage enter-${data.entrance}`}>
        <div className={['graph-node', ...state].filter(Boolean).join(' ')} title={data.title}>
          {(data.virtual || data.solid) && (
            <svg className="node-outline" aria-hidden="true">
              <rect x="1" y="1" width={NODE_SIZE.width - 2} height={NODE_SIZE.height - 2} rx="15" />
            </svg>
          )}
          <strong>{data.title}</strong>
          <span className="graph-node-meta">
            {data.groupSize ? <span>主题组 · {data.groupSize} 项</span> : data.generating ? <em className="waiting">{data.locked ? '正在融合' : '正在回答'}</em> : data.virtual ? <span>{data.rounds ? '待确认' : '待探索'}</span> : (
              <>
                {data.rounds > 0 && (
                  <span className="round-dots" aria-hidden="true">
                    {Array.from({ length: Math.min(data.rounds, MOST_DOTS) }, (_, index) => <i key={index} />)}
                  </span>
                )}
                <span>{data.rounds ? `${data.rounds} 轮` : '还没聊'}</span>
                {data.locked ? <span>只能看</span> : data.knowledge > 0 && <span>{data.knowledge} 条知识</span>}
              </>
            )}
          </span>
        </div>
      </div>
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
    </>
  );
});
