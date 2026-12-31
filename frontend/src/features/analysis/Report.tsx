import { onPhone } from '../../shared/shell';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { NodeDensity, Region, ReportSource } from '../../shared/types';
import { calm, timing } from '../../shared/motion';
import { clockTime, dayLabel } from '../../shared/time';
import { BigBang } from './BigBang';
import { EMPTY_REPORT, type ReportState } from './useReports';

interface ReportProps {
  region: Region;
  state?: ReportState;
  onLoad: (regionId: string, reportId?: string) => void;
  onCancel: (regionId: string) => void;
  onNavigate: (nodeId: string, messageId?: string) => void;
  draftTargets: { id: string; title: string }[];
  onDraft: (question: string, target: string) => void;
  onClose: () => void;
}

export function Report({
  region, state = EMPTY_REPORT, onLoad, onCancel, onNavigate, onDraft, draftTargets, onClose,
}: ReportProps) {
  const { report, loading, generating, progress, stage, error } = state;
  const [selected, setSelected] = useState<string>();
  const [bornId, setBornId] = useState<string>();
  const previous = useRef<string | null>();
  // 另一窗口可能刚刚写入更新的报告。保留正在看的版本，目录排序不代替用户选择。
  const current = selected ?? report?.id;
  const edition = state.history.find(item => item.id === current) ?? state.history[0];
  const id = edition?.id, hidden = edition?.hidden;
  useLayoutEffect(() => {
    if (generating) {
      if (previous.current === undefined) previous.current = report?.id ?? null;
      setSelected(undefined);
      setBornId(undefined);
      return;
    }
    const before = previous.current;
    previous.current = undefined;
    if (before !== undefined && id && id !== before && id === report?.id) {
      // 本次回执已包含完整报告。无需立刻再取一次，也不重放切换旧报告的入场动画。
      setSelected(id);
      if (!calm()) setBornId(id);
    } else if (id) onLoad(region.id, id);
  }, [id, region.id, region.lastActiveAt, onLoad, generating, hidden]);
  useEffect(() => {
    if (!bornId) return;
    const timer = setTimeout(() => setBornId(undefined), timing.travel);
    return () => clearTimeout(timer);
  }, [bornId]);

  return (
    <section className="report-section">
      <div className="section-heading">
        <span>Big Bang</span>
        {state.history.length > 1 && (
          <select aria-label="回看历次 Big Bang" className="insight-archive" value={id}
            onChange={(event) => { setBornId(undefined); setSelected(event.currentTarget.value); }}>
            {state.history.map((row, index) => (
              <option key={row.id} value={row.id}>
                {index === 0 && '最近 · '}{dayLabel(row.createdAt)} {clockTime(row.createdAt)}
                {row.hidden ? ' · 依据失效' : ''}
              </option>
            ))}
          </select>
        )}
        <button className="icon-button" onClick={onClose} aria-label="关闭 Big Bang">×</button>
      </div>
      {generating && (
        <>
          {!onPhone && <p className="panel-description">{state.target?.note}</p>}
          <button className="button secondary full-width" onClick={() => onCancel(region.id)}
            disabled={state.stopping}>{state.stopping ? '正在确认结果…' : '停止生成'}</button>
        </>
      )}
      {(generating || bornId) && (
        <BigBang generating={generating} progress={progress} stage={stage} />
      )}
      {error && <div className="inline-error" role="alert"><span>{error}</span></div>}
      {state.readError && <p className="error-text" role="alert">
        {state.readError} <button className="text-button" onClick={() => onLoad(region.id, id)}>重试读取</button>
      </p>}
      {hidden && !report && !loading && <p className="muted">依据已变化或撤回，无法复核这次发现。</p>}
      {state.notice && <p role="status" className="muted">{state.notice}</p>}
      {report?.stale && !report.content.unavailable && (
        <p className="notice-banner">此后思维脉络有过调整。这里保留当时的发现。</p>
      )}
      {loading && !report && <p className="muted">正在读取…</p>}
      {report && (
        <ReportBody
          key={report.id}
          born={report.id === bornId}
          report={report}
          onNavigate={onNavigate}
          draftTargets={draftTargets}
          onDraft={onDraft}
        />
      )}
    </section>
  );
}

type BodyProps = Pick<ReportProps, 'onNavigate' | 'onDraft' | 'draftTargets'> & {
  report: NonNullable<ReportState['report']>;
  /** 刚写好：淡入，不是啪一下换上。 */
  born: boolean;
};

function DraftAction({ question, draftTargets, onDraft }: Pick<ReportProps, 'draftTargets' | 'onDraft'> & { question: string }) {
  const [choice, choose] = useState(draftTargets[0]?.id);
  const target = draftTargets.find(node => node.id === choice) ?? draftTargets[0];
  if (!target) return <p className="muted">请先选择可编辑的对话。</p>;
  return <div className="report-draft">
    {draftTargets.length > 1 ?
      <label>草稿位置
        <select value={target.id} onChange={e => choose(e.target.value)}>
          {draftTargets.map((node, i) => <option key={node.id} value={node.id}>
            {i ? '当前对话' : '出发对话'} · {node.title}
          </option>)}
        </select>
      </label> : <span>追加到「{target.title}」的草稿</span>}
    <button type="button" className="text-button branch-button" onClick={() => onDraft(question, target.id)}>放进输入框</button>
  </div>;
}

function ReportBody({ report, born, onNavigate, onDraft, draftTargets }: BodyProps) {
  const { content } = report;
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

  const explore = (question: string) => (
    <DraftAction key={draftTargets.map(node => node.id).join('/')} {...{ question, draftTargets, onDraft }} />
  );
  const insight = content.insight;
  const coverage = content.stats?.coverage;
  return (
    <div className={`report-content ${born ? 'arriving' : ''}`} data-testid="bigbang-report">
      <p className="muted">{dayLabel(report.createdAt)} · {clockTime(report.createdAt)}
        {report.newRounds > 0 && !content.unavailable && ` · 此后多了 ${report.newRounds} 轮`}</p>
      {insight && <h3 className="insight-title">{insight.discovery}</h3>}
      <p className="report-overview">{content.overview}</p>
      {insight && (
        <>
          <h3>对照依据</h3>
          <div className="insight-sides">
            {content.anchors?.map((anchor, index) => {
              const source = sources.get(anchor.messageId);
              if (!source) return null;
              const replay = () => window.dispatchEvent(new CustomEvent('mindnova:replay', {
                detail: { regionId: report.regionId, seq: anchor.seq },
              }));
              return (
                <div key={index}>
                  <strong>{index ? '第二处' : '第一处'} · {anchor.label}</strong>
                  <button type="button" className="citation"
                    onClick={() => onNavigate(source.nodeId, source.messageId)}>
                    {source.nodeTitle} #{source.seq} ↗
                  </button>
                  {anchor.seq > 0 && <button type="button" className="text-button" onClick={replay}>回到当时</button>}
                </div>
              );
            })}
          </div>
          <h3>原来分别知道的</h3><p>{insight.known}</p>
          <h3>放在一起看</h3><p>{insight.added}</p>
          {cite(insight.source_ids)}
          <h3>什么情况下不成立</h3><p>{insight.limit}</p>
          <h3>下一次验证</h3><p>{insight.verify}</p>
          {explore(insight.verify)}
          {coverage && <p className="muted">本次依据来自区域内 {coverage.included} 条消息的节选，未分析其余内容。</p>}
        </>
      )}
      {!insight && content.stats && <Stats stats={content.stats} onNavigate={onNavigate} />}

      <Section title="走过的路" items={content.path} render={(item) => (
        <><p>{item.step}</p>{cite(item.source_ids)}</>
      )} ordered />
      <Section title="值得核对的解释" items={content.patterns} render={(item) => (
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
      <Section title="可能忽略的条件" items={content.blind_spots} render={(item) => (
        <><h4>{item.title}</h4>{item.why && <p>{item.why}</p>}{cite(item.source_ids)}</>
      )} />
      <Section title="还没解决的问题" items={content.unresolved_questions} render={(item) => (
        <><p>{item.question}</p>{cite(item.source_ids)}{explore(item.question)}</>
      )} />
      <Section title="下一步可以问" items={content.next_steps} render={(item) => (
        <><h4>{item.question}</h4>{item.why && <p>{item.why}</p>}{cite(item.source_ids)}{explore(item.question)}</>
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
