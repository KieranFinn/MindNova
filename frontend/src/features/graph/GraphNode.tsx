import { Fragment, memo, useLayoutEffect, useMemo, useRef } from 'react';
import { words } from '../../shared/words';
import { Handle, Position, useUpdateNodeInternals, type Node, type NodeProps } from '@xyflow/react';
import type { Entrance } from './stage';
import { calm } from '../../shared/motion';
import { endOf, plateFrames, typeFrames, type Growth } from './growth';
import type { StarVisual } from './starLayout';
import { NodePerch } from '../companion/Companion';

export type TopicNode = Node<{
  star?: StarVisual; shortcut?:string;
  keyId: string; cursor: boolean;
  title: string; rounds: number; generating: boolean;
  /** 模型建议的方向，用户还没确认它和上层有关。 */
  virtual: boolean;
  predicted?: boolean;
  groupSize?: number;
  foldedCount?: number;
  researchCount?: number;
  /** 整个区域的起点。 */
  root: boolean;
  /** 怎么登场。只在第一次画出来时用。 */
  entrance: Entrance;
  growth?: Growth;
  origin?: string;
  /** 刚刚由虚转实。 */
  solid: boolean;
  /** 正在融合：来源只能看；还没写好的新节点也算。 */
  locked: boolean;
}, 'topic'>;

/** 聊了几轮就亮几个点，一眼看出哪里挖得深。再多也只画这么多，数字写在旁边。 */
const MOST_DOTS = 5;

/** 在屏幕坐标内避让边缘。定位点和命中框都不动，只把展开的卡片向画布内推。 */
function containCard(e:React.PointerEvent<HTMLDivElement>) {
  const spot=e.currentTarget, frame=spot.closest('.graph-canvas')?.getBoundingClientRect();
  if(!frame||e.buttons)return;
  const rect=spot.getBoundingClientRect();
  const x=rect.left+rect.width/2,y=rect.top+rect.height/2;
  const w=Math.min(frame.width-12,Math.max(168,Math.min(348,(spot.querySelector('strong')?.textContent?.length??0)*14+30)));
  spot.style.setProperty('--expanded',w+'px');
  spot.style.setProperty('--dx',Math.min(frame.right-w/2-5,Math.max(frame.left+w/2+5,x))-x+'px');
  spot.style.setProperty('--dy',Math.min(frame.bottom-38,Math.max(frame.top+38,y))-y+'px');
  spot.dataset.tip=y-frame.top>94?'above':'below';
}

/** 外面一层只管登场和退场，里面的卡片管平时的状态：状态变来变去，不会让登场再演一遍。 */
export const GraphNode = memo(function GraphNode({ id, data, selected }: NodeProps<TopicNode>) {
  const count = data.researchCount ?? 0;
  const runs = useMemo(() => words(data.title), [data.title]);
  // 改名可能改变行数。外框尺寸没有变化，仍需让连线重读两端的实际位置。
  const update = useUpdateNodeInternals();
  const prior = useRef(data.title);
  const plate = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const card = plate.current, plan = data.growth;
    if (!card || !plan || calm() || !card.animate || performance.now() >= endOf(plan)) return;
    const options = { duration:523*plan.scale, delay:plan.open-performance.now(), fill:'both' as const };
    const animations = [card.animate(plateFrames, options)];
    const labels=data.star?card.parentElement!.querySelectorAll('.star-caption,.star-ring'):card.querySelectorAll('strong, .graph-node-meta');
    for (const label of labels) animations.push(label.animate(typeFrames,options));
    return () => { for (const animation of animations) animation.cancel(); };
  },[data.growth,!!data.star]);
  useLayoutEffect(() => {
    if (prior.current === data.title) return;
    prior.current = data.title;
    update(id);
  }, [update, id, data.title]);
  const state = [
    data.cursor && 'key-current',
    data.groupSize && 'topic-group', data.root && 'root', !data.rounds && !count && 'untouched',
    data.solid && 'solidifying', data.locked && 'locked', count > 0 && 'has-research',
  ];
  const title = [
    data.title, data.rounds > 0 && data.rounds + ' 轮',
    data.predicted ? '待提问' : data.virtual && (data.rounds ? '待确认' : '待探索'),
    count > 0 && count + ' 条资料', data.foldedCount && '下层收起 ' + data.foldedCount + ' 项',
  ].filter(Boolean).join(' · ');
  const dot=data.star;
  const card=(
        <div ref={plate} id={data.keyId} role="option" aria-label={title} aria-selected={selected}
          style={data.growth ? { transformOrigin:data.origin } : undefined}
          className={['graph-node', ...state].filter(Boolean).join(' ')} data-space-node={data.predicted ? undefined : id}
          data-predicted={data.predicted ? id : undefined} title={data.predicted || (dot && data.title.length<30) ? undefined : title}>
          {!dot && (data.virtual || data.solid) && (
            <svg className="node-outline" aria-hidden="true">
              <rect width="100%" height="100%" rx="15" />
            </svg>
          )}
          <strong>{runs.map((part, i) => <Fragment key={i}>{i > 0 && <wbr />}{part}</Fragment>)}</strong>
          <span className="graph-node-meta">
            {data.predicted ? <span>待提问</span> : data.groupSize ? <span>主题组 · {data.groupSize} 项</span> : data.generating ? <em className="waiting" aria-label={data.locked ? '正在融合' : '正在回答'} /> : data.virtual ? <span>{data.rounds ? '待确认' : '待探索'}</span> : (
              <>
                {data.rounds > 0 && !data.foldedCount && !count && (
                  <span className="round-dots" aria-hidden="true">
                    {Array.from({ length: Math.min(data.rounds, MOST_DOTS) }, (_, index) => <i key={index} />)}
                  </span>
                )}
                {data.rounds > 0 ? <span>{data.rounds} 轮</span> : !count && <span>还没聊</span>}
                {count > 0 && (!data.rounds || (!data.foldedCount && !data.locked)) &&
                  <span>{data.foldedCount || data.rounds ? '资料 ' + count : count + ' 条资料'}</span>}
                {data.foldedCount ? <span className="folded-count">＋{data.foldedCount} 项</span>
                  : data.locked ? <span>只能看</span> : null}
              </>
            )}
          </span>
        </div>
  );
  return (
    <div className={`node-stage enter-${data.entrance}`}>
      <Handle type="target" position={Position.Top} isConnectable={false} />
      {dot ? <div className={'star-spot'+(dot.cool?' cool':'')+(data.generating?' busy':'')}
        data-tier={dot.tier} onPointerEnter={containCard}
        onPointerDown={event=>{delete event.currentTarget.dataset.tip;}}
        style={{'--dot':dot.radius*2+'px','--hit':dot.hit+'px'} as React.CSSProperties}>
        {card}
        {selected && <i className="star-ring" aria-hidden="true"><i/></i>}
        <NodePerch id={id}/>
        {dot.side!==undefined&&<span className="star-caption" aria-hidden="true"
          style={{width:dot.width,marginLeft:dot.shift,marginTop:dot.side,
            '--away-x':dot.side ? 0 : Math.sign(dot.shift),'--away-y':Math.sign(dot.side)} as React.CSSProperties}>{data.title}</span>}
        {data.shortcut && <span className="intent-shortcut" role="tooltip">{data.shortcut}</span>}
      </div>:<>{card}<NodePerch id={id}/></>}
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
    </div>
  );
});
