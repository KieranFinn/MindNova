import { useEffect, useId, useState, type ReactNode } from 'react';
import type { Anchor, NodeDensity, Region, ReportSource } from '../../shared/types';
import { Hint } from '../../shared/Hint';
import { BigBang } from './BigBang';
import { Disclosure, useTarget, type Target } from './AnalysisAccess';
import { EMPTY_REPORT, type ReportState } from './useReports';

/** 聊得太少看不出是怎么走过来的。和引擎里的 MIN_REPORT_ROUNDS 是同一个数。 */
const MIN_ROUNDS = 3;
/** 圆散开要这么久，放完就拿掉。 */
const OPEN_MS = 700;

interface ReportProps {
  region: Region;
  /** 整个区域一共聊了几轮。 */
  rounds: number;
  nodeCount: number;
  state?: ReportState;
  onLoad: (regionId: string) => void;
  onGenerate: (regionId: string, target: Target) => void;
  onCancel: (regionId: string) => void;
  onNavigate: (nodeId: string, messageId?: string) => void;
  onAsk: (anchor: Anchor, question: string) => Promise<void>;
  onDraft: (question: string) => void;
  onClose: () => void;
}

export function Report({
  region, rounds, nodeCount, state = EMPTY_REPORT, onLoad, onGenerate, onCancel, onNavigate, onAsk, onDraft, onClose,
}: ReportProps) {
  const { report, loading, generating, progress, stage, error } = state;
  const current = useTarget('report');
  const target = state.target ?? current;
  const description = useId();
  // 眼看着它写好的那一刻才散开；停止、出错、切回来看旧报告都不算
  const [watching, setWatching] = useState<string | null | false>(false);
  const [bornId, setBornId] = useState<string | null>(null);
  if (generating && watching === false) setWatching(report?.id ?? null);
  if (!generating && watching !== false) {
    setWatching(false);
    if (report && report.id !== watching) setBornId(report.id);
  }
  useEffect(() => {
    if (!bornId) return;
    const timer = setTimeout(() => setBornId(null), OPEN_MS);
    return () => clearTimeout(timer);
  }, [bornId]);

  // 区域里有了新对话就重读一次，“新增了几轮”才是准的
  useEffect(() => { onLoad(region.id); }, [onLoad, region.id, region.lastActiveAt, region.rootNodeId, nodeCount]);

  return (
    <section className="report-section">
      <div className="section-heading">
        <span>BigBang 报告</span>
        <button className="icon-button" onClick={onClose} aria-label="关闭报告">×</button>
      </div>
      <Hint id="report.what" className="panel-description">不分析你知道了什么，而是看你是怎么一步步走到这里的。每条结论都能点回原话。</Hint>
      <Disclosure id={description} target={target} />
      {generating ? (
        <button className="button secondary full-width" onClick={() => onCancel(region.id)}
          disabled={state.stopping}>{state.stopping ? '正在确认结果…' : '停止生成'}</button>
      ) : (
        <button className="button primary full-width" disabled={rounds < MIN_ROUNDS || !target}
          aria-describedby={target?.note ? description : undefined} onClick={() => target && onGenerate(region.id, target)}>
          {report ? '重新生成报告' : '生成区域报告'}
        </button>
      )}
      {(generating || bornId) && (
        <BigBang generating={generating} progress={progress} stage={stage} />
      )}
      {error && <div className="inline-error" role="alert"><span>{error}</span></div>}
      {state.notice && <p role="status" className="muted">{state.notice}</p>}
      {report?.stale && <div className="warning-banner">生成报告后，探索路径有了变化。可以重新生成报告来查看最新路径。</div>}
      {report && report.newRounds > 0 && (
        <div className="notice-banner">报告之后又多了 {report.newRounds} 轮对话，重新生成才会包含它们。</div>
      )}
      {!report && !generating && (
        <div className="empty-panel">{loading ? '正在读取最近一份报告…' : rounds < MIN_ROUNDS ? (
          <>聊满 {MIN_ROUNDS} 轮就能生成，还差 {MIN_ROUNDS - rounds} 轮。<Hint id="report.counting" inline>几个分支加起来算。</Hint></>
        ) : '还没有报告。'}</div>
      )}
      {report && (
        <ReportBody
          key={report.id}
          born={report.id === bornId}
          report={report}
          onNavigate={onNavigate}
          onAsk={onAsk}
          onDraft={onDraft}
        />
      )}
    </section>
  );
}

type BodyProps = Pick<ReportProps, 'onNavigate' | 'onAsk' | 'onDraft'> & {
  report: NonNullable<ReportState['report']>;
  /** 刚写好：淡入，不是啪一下换上。 */
  born: boolean;
};

function ReportBody({ report, born, onNavigate, onAsk, onDraft }: BodyProps) {
  const { content } = report;
  const [arriving] = useState(born);
  const sources = new Map(report.sources.map((source) => [source.messageId, source]));

  const cite = (ids: string[] = []) => {
    const known = ids.map((id) => sources.get(id)).filter((source): source is ReportSource => Boolean(source));
    if (!known.length) return null;
    return (
      <div className="citations">
        {known.map((source) => (
          <button className="citation" key={source.messageId} onClick={() => onNavigate(source.nodeId, source.messageId)}>
            {source.nodeTitle} #{source.seq} ↗
          </button>
        ))}
      </div>
    );
  };

  /** 有回答可以分叉就直接开分支提问，否则放进输入框，由人决定在哪里问。 */
  const explore = (question: string, ids: string[] = []) => {
    const answer = ids.map((id) => sources.get(id)).find((source) => source?.role === 'assistant');
    return answer ? (
      <button className="text-button branch-button" onClick={() => void onAsk(answer, question)}>从来源分支追问</button>
    ) : (
      <button className="text-button branch-button" onClick={() => onDraft(question)}>放进输入框</button>
    );
  };

  return (
    <div className={`report-content ${arriving ? 'arriving' : ''}`} data-testid="bigbang-report">
      <p className="report-overview">{content.overview}</p>
      {content.stats && <Stats stats={content.stats} onNavigate={onNavigate} />}

      <Section title="走过的路" items={content.path} render={(item) => (
        <><p>{item.step}</p>{cite(item.source_ids)}</>
      )} ordered />
      <Section title="你的思考习惯" items={content.patterns} render={(item) => (
        <><h4>{item.title}</h4>{item.evidence && <p>{item.evidence}</p>}{cite(item.source_ids)}</>
      )} />
      <Section title="主题" items={content.themes} render={(item) => (
        <><h4>{item.title}</h4>{item.summary && <p>{item.summary}</p>}{cite(item.source_ids)}</>
      )} />
      <Section title="联系" items={content.relations} render={(item) => (
        <>
          {item.from && item.to && <h4>{item.from} → {item.to}</h4>}
          {item.description && <p>{item.description}</p>}
          {cite(item.source_ids)}
        </>
      )} />
      <Section title="盲点" items={content.blind_spots} render={(item) => (
        <><h4>{item.title}</h4>{item.why && <p>{item.why}</p>}{cite(item.source_ids)}</>
      )} />
      <Section title="还没解决的问题" items={content.unresolved_questions} render={(item) => (
        <><p>{item.question}</p>{cite(item.source_ids)}{explore(item.question, item.source_ids)}</>
      )} />
      <Section title="下一步可以问" items={content.next_steps} render={(item) => (
        <><h4>{item.question}</h4>{item.why && <p>{item.why}</p>}{cite(item.source_ids)}{explore(item.question, item.source_ids)}</>
      )} />
    </div>
  );
}

interface SectionProps<T> {
  title: string;
  items?: T[];
  ordered?: boolean;
  render: (item: T) => ReactNode;
}

/** 空的小节不显示，旧报告缺字段也不会出错。 */
function Section<T>({ title, items, ordered, render }: SectionProps<T>) {
  if (!items?.length) return null;
  return (
    <>
      <h3>{title}</h3>
      <ol className={ordered ? 'report-steps' : 'report-cards'}>
        {items.map((item, index) => <li key={index}>{render(item)}</li>)}
      </ol>
    </>
  );
}

interface StatsProps {
  stats: NonNullable<NonNullable<ReportState['report']>['content']['stats']>;
  onNavigate: (nodeId: string) => void;
}

function Stats({ stats, onNavigate }: StatsProps) {
  const { coverage } = stats;
  const nodes = (items: NodeDensity[]) => items.map((item) => (
    <button className="node-chip" key={item.node_id} onClick={() => onNavigate(item.node_id)}>{item.title} · {item.rounds} 轮</button>
  ));
  return (
    <div className="report-stats">
      <p>{stats.nodes} 个节点，{stats.rounds} 轮对话，最深 {stats.max_depth} 层。</p>
      {stats.dense.length > 0 && <div><span>聊得最多</span>{nodes(stats.dense)}</div>}
      {stats.sparse.length > 0 && <div><span>浅尝辄止</span>{nodes(stats.sparse)}</div>}
      {(coverage.included < coverage.total || coverage.shortened > 0) && (
        <p className="muted">
          记录太长，这次读了 {coverage.included} / {coverage.total} 条消息
          {coverage.shortened > 0 && `，其中 ${coverage.shortened} 条只读了节选`}。
        </p>
      )}
    </div>
  );
}
