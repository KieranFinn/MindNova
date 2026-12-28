import { lazy, Suspense, useState, type ComponentProps, type ComponentType, type ReactNode } from 'react';
import { ErrorBoundary } from './ErrorBoundary';
import { useModalLayer } from './Modal';
import { Thinking } from './Thinking';

/** 本机代码还在读取时，也要能按 Esc 退出并把焦点交还原来的按钮。 */
function PendingDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const { props } = useModalLayer(close);
  return <dialog {...props} className="deferred-dialog" aria-label={title}
    onClick={e => { if (e.target === e.currentTarget) close(); }}>{children}</dialog>;
}

/** 只预读本机代码。内容和数据由面板挂载后自己读取，不在悬停时请求。 */
export function deferred<P extends object>(name: string, read: () => Promise<ComponentType<P>>, modal = false) {
  let pending: ReturnType<typeof read> | undefined;
  const load = () => pending ??= read();
  const warm = () => { if (!pending) void load().catch(() => { pending = undefined; }); };
  const Panel = lazy(async () => ({ default: await load() }));
  function Deferred(props: ComponentProps<typeof Panel> & { onClose?: () => void }) {
    const [cancelled, cancel] = useState(false);
    // 离场动画仍会保留组件一小段时间，读完的面板不能在这时重新打开。
    if (cancelled) return null;
    const close = () => { cancel(true); props.onClose?.(); };
    const layer = (body: ReactNode, title: string) => modal && props.onClose
      ? <PendingDialog title={title} close={close}>{body}</PendingDialog> : body;
    return <ErrorBoundary fallback={layer(<div className="panel-state error-text deferred-state" role="alert">
      暂时无法打开{name}
      {props.onClose && <button className="small-button" onClick={close}>关闭</button>}
    </div>, name + '加载失败')}>
      <Suspense fallback={layer(<div className="deferred-state"><Thinking label={'正在打开' + name + '…'} late /></div>, '正在打开' + name)}>
        <Panel {...props} />
      </Suspense>
    </ErrorBoundary>;
  }
  return Object.assign(Deferred, { intent: { onPointerEnter: warm, onFocus: warm } });
}
