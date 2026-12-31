import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useEvent } from '../shared/useEvent';
import { TaskElapsed, useTasks } from '../features/analysis/BackgroundTasks';
import { checkAgain, clearTasks, forgetReceipt, labels, restoreTasks, stopTask, type Job } from '../features/analysis/taskRegistry';
import { Modal } from '../shared/Modal';
import type { AppModel } from './useApp';

const endings = { success: '已完成', failed: '未完成', cancelled: '已停止' };

function PendingActions({ job }: { job: Job }) {
  const [confirm, ask] = useState(false);
  return confirm ? <div className="panel-description">
    移除后将不再核对这次回执。它不会取消原任务，再次生成可能重复收费。
    <button type="button" className="text-button" onClick={() => ask(false)}>保留</button>
    <button type="button" className="text-button" onClick={() => forgetReceipt(job)}>确认移除</button>
  </div> : <div>
    <button type="button" className="text-button" onClick={() => checkAgain(job)}>重新核对回执</button>
    <button type="button" className="text-button" onClick={() => ask(true)}>已自行核对，移除记录</button>
  </div>;
}

export function TaskCenter({ app }: { app: AppModel }) {
  const tasks = useTasks();
  const [open, show] = useState(false);
  const [notice, notify] = useState<Job>();
  const titles = useRef(new Map<string, string>());
  useEffect(restoreTasks, []);
  const title = (job: Job) => app.nodes[job.nodeId]?.title ?? app.capsules.find(c => c.id === job.nodeId)?.title;
  useEffect(() => {
    // 切区后原节点不再出现在当前树里。标题只在本窗口保留，跟随最近任务一起释放。
    const next = new Map<string, string>();
    for (const job of tasks) {
      const value = title(job) || titles.current.get(job.nodeId);
      if (value) next.set(job.nodeId, value);
    }
    titles.current = next;
  }, [tasks, app.nodes, app.capsules]);
  const previous = useRef(tasks);
  const completed = useEvent((job: Job) => {
    if (!open && job.nodeId !== app.activeNodeId && job.result?.status !== 'cancelled') notify(job);
  });
  useEffect(() => {
    if (!tasks.length) show(false);
    const latest = tasks[0];
    if (latest?.result && !previous.current.includes(latest)) completed(latest);
    previous.current = tasks;
  }, [tasks, completed]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => notify(undefined), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  if (!tasks.length) return null;
  const active = tasks.filter(job => !job.result && !job.waiting);
  const pending = tasks.filter(job => job.waiting);
  const ended = tasks.filter(job => job.result);
  const latest = tasks[0];
  const failed = ended.filter(job => job.result?.status === "failed").length;
  async function visit(job: Job) {
    show(false);
    const { nodeId, messageId } = job;
    if (app.capsules.some(c => c.id === nodeId)) {
      app.openCapsule(nodeId, messageId);
      return;
    }
    if (app.nodes[nodeId]) app.openNode(nodeId, messageId);
    else {
      const region = app.regions.find(r => r.id === job.regionId);
      if (!region || region.id === app.activeRegionId) return;
      await app.workspace.openRegion(region, nodeId);
    }
  }
  return <>
    {notice?.result && tasks.includes(notice) && app.shell.current && createPortal(
      <div className="task-notice" role="status">
        {title(notice) || titles.current.get(notice.nodeId) || '后台任务'} · {labels[notice.kind]}{endings[notice.result.status]}
      </div>, app.shell.current.ownerDocument.body)}
    <button type="button" className="unsent-link task-launcher" onClick={() => { notify(undefined); show(true); }} aria-haspopup="dialog">
      后台任务<span aria-live="polite">{active.length || pending.length ?
        [active.length && active.length + ' 项进行中', pending.length && pending.length + ' 项待核对'].filter(Boolean).join(' · ') :
        failed && ended.length > 1 ? failed + " 项未完成" : labels[latest.kind] + (latest.result ? endings[latest.result.status] : '')}</span>
    </button>
    {open && <Modal title="后台任务" onClose={() => show(false)}>
      <p className="panel-description">切换会话后继续运行。退出应用会中断尚未保存的任务。</p>
      <div className="task-list">
        {[...active, ...pending, ...ended].map(job => {
          const region = app.regions.find(r => r.id === job.regionId);
          const available = !!title(job) || (!!region && region.id !== app.activeRegionId);
          return <section className="task-item" key={job.key}>
            <div className="task-line">
              <strong>{labels[job.kind]}</strong>
              {job.waiting ? <span>待核对</span> : job.result ? <span>{endings[job.result.status]}</span> :
                <TaskElapsed startedAt={job.startedAt} />}
              {!job.result && !job.waiting && <button type="button" className="text-button" disabled={job.stopping}
                onClick={() => stopTask(job)}>停止</button>}
            </div>
            <button type="button" className="task-source" disabled={!available} onClick={() => void visit(job)}
              title={available ? '回到原会话' : '原会话暂不可用'}>
              {title(job) || titles.current.get(job.nodeId) || region?.name || '原会话'}{available && ' ›'}
            </button>
            <div className="panel-description">{job.result ? job.result.message :
              job.stopping ? '正在停止…' : job.phase}</div>
            {!job.result && job.target?.recipient && <div className="panel-description">{job.target.recipient}</div>}
            {job.waiting && <PendingActions job={job} />}
            {job.result?.status === 'failed' && available && <button type="button" className="text-button"
              onClick={() => void visit(job)}>回到原会话核对后重试</button>}
          </section>;
        })}
      </div>
      {!!ended.length && <button type="button" className="text-button" onClick={() => {
        clearTasks();
        if (!active.length && !pending.length) show(false);
      }}>清除已结束记录</button>}
    </Modal>}
  </>;
}
