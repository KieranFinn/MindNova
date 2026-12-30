import type { InferenceStage } from '../../shared/types';
import { duration, type lastTiming } from './receipt';

type Timing = ReturnType<typeof lastTiming>;
const status = { running:'进行中', completed:'', cancelled:'已取消', failed:'未完成' };
const kind = { local:'本机', api:'API', offline:'离线演示' };

function Stage({row, earlier}:{row:InferenceStage; earlier:boolean}) {
  const metrics = [
    row.firstMs != null && (row.kind === 'local' ? '首词 ' : '首段 ') + duration(row.firstMs),
    row.inferenceMs != null && '引擎 ' + duration(row.inferenceMs),
  ].filter(Boolean).join(' · ');
  return <div className="run-row">
    <dt>{earlier && <small>#{row.seq} </small>}{row.label}
      <small>{kind[row.kind]}{row.model && ' · ' + row.model}</small>
    </dt>
    <dd>{status[row.status]} {duration(row.elapsedMs)}{metrics && <small>{metrics}</small>}</dd>
  </div>;
}

/** 正式问答取原回执。后台与附加调用可并行，逐项展示，不相加。 */
export function InferenceTimes({timing, runs}:{timing:Timing; runs:InferenceStage[]}) {
  if (!timing && !runs.length) return null;
  const seq = timing?.seq;
  const audit = timing?.audit;
  const call = audit?.elapsedMs != null && audit.beforeSendMs != null
    ? duration(audit.elapsedMs - audit.beforeSendMs) : '';
  const earlier = (row:InferenceStage) => row.seq != null && row.seq !== seq && row.status !== 'running';
  const prior = runs.filter(earlier);
  const running = runs.some(row=>row.status === 'running');
  return <details className="node-section node-runs">
    <summary>推理用时<small>{seq != null && '#' + seq + ' · '}
      {running ? '进行中' : timing?.issue || timing?.elapsed || runs.length + ' 次调用'}</small></summary>
    <div>
    <dl>
      {timing && <div className="run-row">
        <dt>{timing.issue ? '对话请求 · ' + timing.issue : '对话回答'}<small>{timing.audit.receiver}</small></dt>
        <dd>{timing.elapsed && '全程 ' + timing.elapsed}
          <small>{[timing.first && '首字 ' + timing.first, call && '模型请求 ' + call].filter(Boolean).join(' · ')}</small>
        </dd>
      </div>}
      {runs.filter(row=>!earlier(row)).map((row,i)=><Stage key={i} row={row} earlier={row.seq != null && row.seq !== seq} />)}
    </dl>
    {!!prior.length && <details>
      <summary>其他轮次 · {prior.length} 次调用</summary>
      <dl>{prior.map((row,i)=><Stage key={i} row={row} earlier />)}</dl>
    </details>}
    </div>
  </details>;
}
