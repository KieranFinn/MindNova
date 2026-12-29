import { lazy, Suspense, useState } from 'react';
import { ErrorBoundary } from '../../shared/ErrorBoundary';
import { Modal } from '../../shared/Modal';

const Workspace = lazy(() => import('./Workspace'));
/** 只在本人主动打开后读取。此入口与普通区域、胶囊、导出和应用标题相互独立。 */
export function ResearchEntry() {
  const [opened, show] = useState(false);
  const [writing, lock] = useState(false);
  return <>
    <button type="button" className="text-button" aria-haspopup="dialog" onClick={() => show(true)}
      title="查看本机接入的讨论与来源">外部资料</button>
    {opened && <Modal title="外部资料" wide busy={writing} onClose={() => show(false)}>
      <ErrorBoundary fallback={<div role="alert" className="panel-state">
        无法打开外部资料，请关闭后重试。
        <button className="button secondary" onClick={() => { lock(false); show(false); }}>关闭</button>
      </div>}>
        <Suspense fallback={<p className="panel-state">正在打开本机资料…</p>}>
          <Workspace writing={writing} lock={lock} />
        </Suspense>
      </ErrorBoundary>
    </Modal>}
  </>;
}
