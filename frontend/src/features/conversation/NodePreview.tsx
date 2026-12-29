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

/** 只显示可读字段，不执行回答中的网页、图解、外链或模型输出的标记。 */
export function NodePreview({data, nodeId, question, estimate, timing, onNavigate}:Props) {
  const {title, fork, progress:p, feedback, segments} = data;
  const clipped = estimate.parts.some(item=>item.kind === 'left_out');
  const figure = estimate.parts.find(item=>item.kind === 'figure');
  const hasInput = !!(segments.length || question || figure);
  return <div className="node-preview">
    <header><strong>{title}</strong>{p && <span>整理至 #{p.seq}</span>}</header>
    {fork && <div className="node-origin">
      <button type="button" onClick={()=>onNavigate(fork.nodeId,fork.messageId)}>来源 · {fork.title} #{fork.seq} ↗</button>
      {fork.selection && <blockquote>{fork.selection}</blockquote>}
      {fork.background && <p>{fork.background}</p>}
    </div>}
    {p && <>
      <dl className="node-progress">
        <Field label="初始提问" text={p.initial} />
        <Field label="研究目的" text={p.goal} />
        <Field label="思路变化" text={p.shift.split('、').join(' → ')} />
        <Field label="已知结论" text={p.known} />
        <Field label="待解决" text={p.open} />
        {p.question !== p.initial && <Field label={'提问 #'+p.seq} text={p.question} />}
        <Field label="回答摘要" text={p.answer} />
      </dl>
      {p.topics.length>0 && <section className="node-topics"><h4>思考轨迹</h4>
        <ol>{p.topics.map((item,i)=><li key={i}>
          <span>{item.text}</span>{item.merges>0 && <small>合并 {item.merges} 次</small>}
        </li>)}</ol>
      </section>}
    </>}
    {!!feedback.length && <section className="node-feedback">
      <h4>学习反馈</h4>
      <dl>{feedback.map((f,i)=><Field key={i} label={f.concept} text={[f.observation,f.change].filter(Boolean).join(' · ')} />)}</dl>
    </section>}
    <InferenceTimes timing={timing} runs={data.runs ?? []} />
    {hasInput ? <section className="node-input">
      <h4>本次输入 <small>约 {amount(estimate.used)} token{clipped && ' · 部分内容已节选或省略'}</small></h4>
      {question && <dl><Field label="当前提问" text={question} /></dl>}
      {figure && <dl><Field label="指定图示" text={figure.title} /></dl>}
      {segments.slice().reverse().map(group=><section key={group.nodeId}>
        {group.nodeId !== nodeId && <strong>{group.title}</strong>}
        {group.opening && <dl><Field label="融合开头" text={group.opening} /></dl>}
        {group.turns.slice().reverse().map(turn=><article key={turn.messageId}>
          <button type="button" onClick={()=>onNavigate(group.nodeId,turn.messageId)}>
            {group.nodeId !== nodeId && '来源 · '}{group.title} #{turn.seq} ↗
          </button>
          <dl>
            <Field label="问" text={turn.question} />
            <Field label="答" text={turn.answer} />
          </dl>
        </article>)}
        {group.excerpt && <dl><Field label="原句摘录" text={group.excerpt} /></dl>}
      </section>)}
    </section> : <p className="node-empty">本次没有带入历史问答。</p>}
  </div>;
}
