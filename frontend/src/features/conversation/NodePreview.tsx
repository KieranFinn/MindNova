import { memo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { amount, type lastTiming } from './receipt';
import { InferenceTimes } from './InferenceTimes';
import type { ContextEstimate, NodePreview as Preview } from '../../shared/types';

interface Props {
  data:Preview;
  nodeId:string;
  question:string;
  estimate:ContextEstimate;
  timing:ReturnType<typeof lastTiming>;
  onNavigate:(nodeId:string,messageId?:string)=>void;
}

function Field({label, text}:{label:string; text:string}) {
  return text ? <div className="node-field"><dt>{label}</dt><dd>{text}</dd></div> : null;
}

// 仅为整理后的短摘要排版。保留链接文字，不挂载链接、图片、网页或交互式回答。
const SummaryText = memo(function SummaryText({text}:{text:string}) {
  return <div className="node-summary">
    <ReactMarkdown remarkPlugins={[remarkGfm]} unwrapDisallowed
      allowedElements={['p','strong','em','del','code','pre','blockquote','ol','ul','li','br',
        'h1','h2','h3','h4','h5','h6','table','thead','tbody','tr','th','td']}>{text}</ReactMarkdown>
  </div>;
});

type Turn = Preview['segments'][number]['turns'][number];

/** 只折显示，展开后看的仍是这轮选入的原文。 */
function Pair({question,answer}:Pick<Turn,'question'|'answer'>) {
  return <details className="node-pair">
    <summary>
      {question && <span><b>问</b><span>{question}</span></span>}
      {answer && <span><b>答</b><span>{answer}</span></span>}
    </summary>
  </details>;
}

function Overview({data, nodeId, onNavigate}:Pick<Props,'data'|'nodeId'|'onNavigate'>) {
  const {fork, progress:p, feedback} = data;
  // 未生成笔记时只能回看本次获准带入的本节点问答，不从原始消息或父分支取材。
  const turns = data.segments.find(g=>g.nodeId === nodeId)?.turns;
  const latest = !p && turns?.[turns.length-1];
  if (!p && !latest && !fork && !feedback.length) return null;
  const progress = p && (p.goal || p.shift || p.known || p.open);
  return <details className="node-section node-overview">
    <summary>节点概览<small>{p ? '整理至 #' + p.seq : latest ? '最近问答 #' + latest.seq : '暂无笔记'}</small></summary>
    <div>
      {fork && <details className="node-group node-origin">
        <summary>分叉背景<small>{fork.title} #{fork.seq}</small></summary>
        <button type="button" onClick={()=>onNavigate(fork.nodeId,fork.messageId)}>来源 · {fork.title} #{fork.seq} ↗</button>
        {fork.selection && <blockquote>{fork.selection}</blockquote>}
        {fork.background && <p>{fork.background}</p>}
      </details>}
      {progress && <details className="node-group node-progress">
        <summary>会话进展</summary>
        <dl>
          <Field label="研究目的" text={p.goal} />
          <Field label="思路变化" text={p.shift.split('、').join(' → ')} />
          <Field label="已知结论" text={p.known} />
          <Field label="待解决" text={p.open} />
        </dl>
      </details>}
      {p && <details className="node-group node-recent">
        <summary>最近问答<small>#{p.seq}</small></summary>
        <dl>
          {p.question && p.initial !== p.question && <Field label="初始提问" text={p.initial} />}
          <Field label={p.initial === p.question ? '初始提问' : '提问'} text={p.question || p.initial} />
          {p.answer && <div className="node-field"><dt>回答摘要</dt><dd><SummaryText text={p.answer} /></dd></div>}
        </dl>
      </details>}
      {latest && <Pair {...latest} />}
      {p && p.topics.length>0 && <details className="node-group node-topics">
        <summary>思考轨迹<small>{p.topics.length} 条</small></summary>
        <ol>{p.topics.map((item,i)=><li key={i}>
          <span>{item.text}</span>{item.merges>0 && <small>合并 {item.merges} 次</small>}
        </li>)}</ol>
      </details>}
      {!!feedback.length && <details className="node-group node-feedback">
        <summary>学习反馈<small>{feedback.length} 项</small></summary>
        <dl>{feedback.map((f,i)=><Field key={i} label={f.concept} text={[f.observation,f.change].filter(Boolean).join(' · ')} />)}</dl>
      </details>}
    </div>
  </details>;
}

export function NodePreview({data, nodeId, question, estimate, timing, onNavigate}:Props) {
  const {title, segments} = data;
  const clipped = estimate.parts.some(item=>item.kind === 'left_out');
  const figure = estimate.parts.find(item=>item.kind === 'figure');
  const hasInput = !!(segments.length || question || figure);
  return <div className="node-preview">
    <header><strong>{title}</strong></header>
    <Overview {...{data,nodeId,onNavigate}} />
    <InferenceTimes timing={timing} runs={data.runs ?? []} />
    {hasInput ? <details className="node-section node-input">
      <summary>本次输入<small>约 {amount(estimate.used)} token{clipped && ' · 部分节选'}</small></summary>
      <div>
        {clipped && <p>部分内容已节选或省略。</p>}
        {question && <dl><Field label="当前提问" text={question} /></dl>}
        {figure && <dl><Field label="指定图示" text={figure.title} /></dl>}
        {segments.slice().reverse().map(group=><section key={group.nodeId}>
          {group.nodeId !== nodeId && <strong>{group.title}</strong>}
          {group.opening && <dl><Field label="融合开头" text={group.opening} /></dl>}
          {group.turns.slice().reverse().map(turn=><article key={turn.messageId}>
            <button type="button" onClick={()=>onNavigate(group.nodeId,turn.messageId)}>
              {group.nodeId !== nodeId && '来源 · '}{group.title} #{turn.seq} ↗
            </button>
            <Pair {...turn} />
          </article>)}
          {group.excerpt && <dl><Field label="原句摘录" text={group.excerpt} /></dl>}
        </section>)}
      </div>
    </details> : <p className="node-empty">本次没有带入历史问答。</p>}
  </div>;
}
