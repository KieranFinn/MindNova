import { memo, useState, type CSSProperties } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { NODE_SIZE } from './layout';
import type { Entrance } from './stage';

export type TopicNode = Node<{
  title: string; rounds: number; knowledge: number; generating: boolean;
  /** 模型建议的方向，用户还没确认它和上层有关。 */
  virtual: boolean;
  /** 整个区域的起点。 */
  root: boolean;
  /** 怎么登场，晚多少毫秒。只在第一次画出来时用。 */
  entrance: Entrance; delay: number;
  /** 正在往下伸出新分支；growing 是还在等新分支建好。 */
  reaching: boolean; growing: boolean;
  /** 刚刚由虚转实。 */
  solid: boolean;
}, 'topic'>;

/** 聊了几轮就亮几个点，一眼看出哪里挖得深。再多也只画这么多，数字写在旁边。 */
const MOST_DOTS = 5;

/**
 * 分三层，各动各的：接线的点在最外面，不跟着缩放，线就不会接歪；
 * 中间一层只管登场和退场；里面的卡片管平时的状态，状态变来变去也不会让登场再演一遍。
 */
export const GraphNode = memo(function GraphNode({ data }: NodeProps<TopicNode>) {
  // 答完的那一刻亮一下；切过来就已经答完的不算
  const [answering, setAnswering] = useState(data.generating);
  const [answered, setAnswered] = useState(false);
  if (answering !== data.generating) {
    setAnswering(data.generating);
    setAnswered(answering);
  }
  const names = (...list: Array<string | false>) => list.filter(Boolean).join(' ');
  return (
    <>
      <Handle type="target" position={Position.Top} isConnectable={false} />
      <div
        className={names('node-stage', `enter-${data.entrance}`, data.root && 'root-stage', data.growing && 'growing')}
        style={{ '--delay': `${data.delay}ms` } as CSSProperties}
      >
        <div
          className={names(
            'graph-node', data.root && 'root', !data.rounds && 'untouched', data.generating && 'generating',
            data.reaching && 'reaching', data.solid && 'solidifying', answered && 'answered',
          )}
          title={data.title}
        >
          {(data.virtual || data.solid) && (
            <svg className="node-outline" aria-hidden="true">
              <rect x="1" y="1" width={NODE_SIZE.width - 2} height={NODE_SIZE.height - 2} rx="15" />
            </svg>
          )}
          <strong>{data.title}</strong>
          <span className="graph-node-meta">
            {data.generating ? <em className="pulse">正在回答</em> : data.virtual ? <span>{data.rounds ? '待确认' : '待探索'}</span> : (
              <>
                {data.rounds > 0 && (
                  <span className="round-dots" aria-hidden="true">
                    {Array.from({ length: Math.min(data.rounds, MOST_DOTS) }, (_, index) => <i key={index} />)}
                  </span>
                )}
                <span>{data.rounds ? `${data.rounds} 轮` : '还没聊'}</span>
                {data.knowledge > 0 && <span>{data.knowledge} 条知识</span>}
              </>
            )}
          </span>
        </div>
        {data.entrance === 'sprout' && <i className="node-seed" aria-hidden="true" />}
      </div>
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
    </>
  );
});
