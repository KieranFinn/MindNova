import type { UpdateState } from './useUpdate';

/** 有新版才出现，放在左下角，不挡着人。 */
export function UpdateNotice({ update }: { update: UpdateState }) {
  if (!update.status || update.status.stage === 'none') return null;
  return (
    <section className="update-notice" aria-label="新版本">
      <strong>有新版 {update.status.latest}</strong>
      <UpdateAction update={update} />
    </section>
  );
}

/** 设置里的那一块：现在是哪一版，手动检查，要不要自动检查。 */
export function VersionNote({ update }: { update: UpdateState }) {
  const { status } = update;
  if (!status) return null;
  return (
    <section className="storage-note">
      <h3>版本</h3>
      <p className="panel-description">
        现在是 {status.current}{status.latest ? `，有新版 ${status.latest}` : ''}。更新不会动你的对话。
      </p>
      {status.notes && <p className="panel-description update-notes">{status.notes}</p>}
      {status.stage === 'none' ? (
        <div className="preset-row">
          <button type="button" className="button secondary" disabled={update.checking} aria-busy={update.checking} onClick={() => void update.check()}>
            {update.checking ? '正在检查…' : '检查更新'}
          </button>
        </div>
      ) : <UpdateAction update={update} />}
      {status.stage === 'none' && update.upToDate && <p role="status" className="result-ok">已经是最新版。</p>}
      {status.stage === 'none' && update.error && <p role="status" className="error-text">{update.error}</p>}
      <label className="update-automatic">
        <input type="checkbox" checked={update.automatic} onChange={(event) => update.setAutomatic(event.target.checked)} />
        打开应用时看看有没有新版（会访问 GitHub，不带任何对话）
      </label>
    </section>
  );
}

function UpdateAction({ update }: { update: UpdateState }) {
  const { status, error } = update;
  if (status?.stage === 'downloading') {
    return <progress className="update-progress" aria-label="下载进度" max={100} value={status.progress} />;
  }
  return (
    <>
      {error && <p role="status" className="error-text">{error}</p>}
      <button type="button" className="button primary" onClick={() => void update.install()}>
        {status?.stage === 'ready' ? '重新打开并更新' : error ? '重试' : '更新并重新打开'}
      </button>
    </>
  );
}
