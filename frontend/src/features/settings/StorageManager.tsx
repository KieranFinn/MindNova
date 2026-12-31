import { useEffect, useRef, useState } from 'react';
import { errorText, exportRegion, getStorage, type RegionUsage, type StorageReport } from '../../shared/api';
import { CopyButton } from '../../shared/CopyButton';
import { Hint } from '../../shared/Hint';
import { Modal } from '../../shared/Modal';
import { backupToFile, canBackup, noMenuBar, onPhone, tellShell } from '../../shared/shell';
import './storage.css';

function size(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes, index = 0;
  while (value >= 1000 && index < units.length - 1) { value /= 1000; index++; }
  return `${value.toLocaleString('zh-CN', { maximumSignificantDigits: 3 })} ${units[index]}`;
}

function Breakdown({ database, usage: u }: StorageReport) {
  const fileBytes = u.databaseBytes + u.journalBytes;
  return <>
    <div className="storage-totals">
      <div>研究区域内容<strong>约 {size(u.regionBytes)}</strong></div>
      <div>{u.allocatedBytes == null ? '数据库文件' : '数据库占用磁盘'}<strong>{size(u.allocatedBytes ?? fileBytes)}</strong></div>
    </div>
    <details className="storage-details">
      <summary>占用明细</summary>
      <p>研究区域按记录内容估算，已计入共享数据库。库内还有独立胶囊、研究来源、索引和空闲页，两项不能相加。</p>
      <dl>
        <div><dt>数据库文件</dt><dd>{size(u.databaseBytes)}</dd></div>
        <div><dt>日志与共享内存文件</dt><dd>{size(u.journalBytes)}</dd></div>
        <div><dt>库内可复用空间</dt><dd>{size(u.reusableBytes)}</dd></div>
      </dl>
      {((u.modelBytes ?? 0) > 0 || (u.backupBytes ?? 0) > 0) && <>
        <p>以下文件单独存放，清理区域不会删除它们。</p>
        <dl>
          {!!u.modelBytes && <div><dt>本地模型</dt><dd>{size(u.modelBytes)}</dd></div>}
          {!!u.backupBytes && <div><dt>应用自管备份</dt><dd>{size(u.backupBytes)}</dd></div>}
        </dl>
      </>}
      {!onPhone && database && <p className="storage-path"><code>{database}</code><CopyButton text={() => database} label="复制路径" /></p>}
    </details>
  </>;
}

type Work = 'refresh' | 'backup' | 'clean' | 'export';

export function StorageManager({ onClean }: { onClean: (id: string, revision: string) => Promise<void> }) {
  const [report, setReport] = useState<StorageReport>();
  const [backed, setBacked] = useState(new Map<string, string>());
  const [confirm, setConfirm] = useState<RegionUsage>();
  const [work, setWork] = useState<Work>();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const native = canBackup();
  const regions = report?.usage.regions ?? [];

  async function run(kind: Work, item?: RegionUsage) {
    if (active.current) return;
    const task = new AbortController();
    const { signal } = task;
    active.current = task;
    setWork(kind);
    setMessage('');
    setError('');
    let cleaned = false;
    try {
      if (kind === 'export' && item) return await exportRegion(item.id);
      if (kind === 'backup') {
        // 不持久化清理资格。保存前后版本相同且没有正在运行的任务，才能在本页手动清理。
        setBacked(new Map());
        const before = await getStorage(signal);
        if (signal.aborted) return;
        if (!await backupToFile(signal)) {
          setMessage('已取消备份，未清理任何资料。');
          return;
        }
        const after = await getStorage(signal);
        if (signal.aborted) return;
        const saved = new Map(before.usage.regions.filter(r => !r.busy).map(r => [r.id, r.revision]));
        const eligible = after.usage.regions.filter(r => !r.busy && saved.get(r.id) === r.revision);
        setReport(after);
        setBacked(new Map(eligible.map(r => [r.id, r.revision])));
        setMessage(eligible.length === after.usage.regions.length
          ? '完整备份已保存。未删除本机资料。'
          : '备份已保存。有变化或正在处理的区域请稍后重新备份。');
        return;
      }
      if (kind === 'clean' && item) {
        if (!item.revision || backed.get(item.id) !== item.revision || item.busy) return;
        try {
          await onClean(item.id, item.revision);
          cleaned = true;
        } catch (reason) {
          setError(errorText(reason, '未能确认清理结果，请刷新。'));
        } finally {
          setBacked(current => { const next = new Map(current); next.delete(item.id); return next; });
        }
        setConfirm(undefined);
        if (signal.aborted) return;
      }
      const next = await getStorage(signal);
      if (signal.aborted) return;
      setReport(next);
      if (cleaned && item) {
        setMessage(`已清理「${item.name}」。` + (next.usage.reusableBytes
          ? '数据库暂时保留部分空闲空间，后续可复用。' : '已刷新本机占用。'));
      }
    } catch (reason) {
      if (!signal.aborted) {
        if (kind === 'clean' || kind === 'refresh') setReport(undefined);
        setError(cleaned ? '区域已清理，暂时无法更新占用，请刷新。' : errorText(reason, '未能完成操作，请重试。'));
      }
    } finally {
      if (active.current === task) { active.current = null; setWork(undefined); }
    }
  }

  useEffect(() => {
    void run('refresh');
    return () => { active.current?.abort(); active.current = null; };
  }, []);

  useEffect(() => {
    if (!work && (message || error)) feedback.current?.scrollIntoView({ block: 'nearest' });
  }, [work, message, error]);

  return <section className="storage-manager" aria-label="存储管理">
    <header>
      <h3>存储管理</h3>
      <button type="button" className="text-button" disabled={!!work} onClick={() => void run('refresh')}>
        {work === 'refresh' ? '统计中…' : '刷新'}
      </button>
    </header>
    {report && <Breakdown {...report} />}
    {native && <div className="storage-actions">
      <button type="button" className="button primary" disabled={!!work} onClick={() => void run('backup')}>
        {work === 'backup' ? '正在备份…' : '导出完整备份'}
      </button>
      {noMenuBar && <button type="button" className="button secondary" disabled={!!work}
        onClick={() => tellShell({ kind: 'restore' })}>从备份恢复…</button>}
    </div>}
    <p className="panel-description">{onPhone
      ? '覆盖更新会保留资料。卸载或清除应用数据会删除本机资料，请先将备份保存到应用外。'
      : '更新或移除应用不会删除单独保存的数据库。'}
      {native && ' 整库备份含私有研究资料，未加密，不含连接授权、模型和未发草稿。'}
      {native && !noMenuBar && <Hint id="settings.backup" inline> 恢复请用「文件」菜单。</Hint>}
    </p>
    {error && <p ref={feedback} className="error-text" role="alert">{error}</p>}
    {message && <p ref={feedback} role="status" className="storage-feedback">{message}</p>}
    {report && <>
      <h4>研究区域 · {regions.length}</h4>
      {!regions.length ? <p className="panel-description">本机还没有研究区域。</p> :
        <p className="panel-description">{native
          ? backed.size ? '展开区域可手动清理。清理前请确认备份已妥善保存。' : '在本页导出完整备份后，可逐个清理。单区 Markdown 仅供阅读。'
          : '展开区域可导出 Markdown。请在应用中备份和清理。'}</p>}
      {regions.map(item => {
        const allowed = !!item.revision && !item.busy && backed.get(item.id) === item.revision;
        return <details key={item.id} className="storage-region">
          <summary>
            <span><b>{item.name}</b><small>{item.nodes} 个节点 · {item.messages} 条消息</small></span>
            <span>约 {size(item.bytes)}</span>
          </summary>
          {item.busy && <p className="panel-description">有任务正在进行，请结束后再备份。</p>}
          {native && !item.busy && !allowed && backed.size > 0 && <p className="panel-description">有新变化，请重新备份。</p>}
          <div className="storage-actions">
            <button type="button" className="text-button" disabled={!!work} onClick={() => void run('export', item)}>导出 Markdown</button>
            {native && <button type="button" className="text-button" disabled={!allowed || !!work}
              aria-label={`清理区域 ${item.name}`} onClick={() => setConfirm(item)}>清理</button>}
          </div>
        </details>;
      })}
    </>}
    {confirm && <Modal title="清理本机研究区域" role="alertdialog" busy={!!work} onClose={() => setConfirm(undefined)}>
      <p>确认清理「{confirm.name}」的 {confirm.nodes} 个节点、{confirm.messages} 条消息及关联资料？</p>
      <p className="delete-impact">图解、练习和未发草稿也会删除。草稿不在备份内。此操作无法撤销，从备份恢复会替换整个数据库。</p>
      {confirm.linked && <p>独立保存的外部研究来源会保留。</p>}
      <div className="modal-actions">
        <button className="button secondary" disabled={!!work} data-modal-focus onClick={() => setConfirm(undefined)}>取消</button>
        <button className="button danger-button" disabled={!!work} onClick={() => void run('clean', confirm)}>
          {work ? '清理中…' : '确认清理'}
        </button>
      </div>
    </Modal>}
  </section>;
}
