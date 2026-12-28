import { useEffect, useRef, useState } from 'react';
import { CopyButton } from '../../shared/CopyButton';
import { errorText } from '../../shared/api/core';
import { pair, updatePair, type Connection, type Permission, type Stream } from '../../shared/api/research';
import { inMacPreview } from '../../shared/shell';
import { stamp } from './records';
import { SyncPanel } from './SyncPanel';
import { pairedForSync } from './syncStatus';
import { useSyncDirectory } from './useSyncDirectory';
import type { Lock } from './Workspace';

const scopes: Record<Permission, string> = { append: '追加材料', read: '读取背景', source: '回读短摘' };
const states = { active: '已配对', paused: '已暂停', revoked: '已撤销', expired: '已过期' };
const aliasPattern = /^[a-z][a-z0-9-]{1,31}$/;
interface Props extends Lock {
  item: Stream;
  online: boolean;
  connections: Connection[];
  readOnly: boolean;
  reload: () => void;
}
interface Secret { code: string; id: string; until: number; alias: string }

export function Connections({ item, online, connections, writing, lock, readOnly, reload }: Props) {
  const [editing, edit] = useState(false);
  const [client, name] = useState('');
  const [alias, rename] = useState('');
  const [days, age] = useState('7');
  const [grants, select] = useState<Permission[]>([]);
  const [secret, issue] = useState<Secret>();
  const [error, report] = useState('');
  const [confirm, ask] = useState('');
  const busy = useRef(false);
  const [clock, tick] = useState(() => Date.now());
  const showSync = !readOnly && !inMacPreview() && connections.some(pairedForSync);
  const sync = useSyncDirectory(item, showSync, reload);
  const valid = !!client.trim() && aliasPattern.test(alias) && grants.length > 0 &&
    Number.isSafeInteger(Number(days)) && Number(days) >= 1 && Number(days) <= 90;
  const active = secret && connections.find(c => c.id === secret.id);
  const show = secret && online && !readOnly && secret.until > Date.now() &&
    (!active || (active.state === 'active' && !active.paired));
  const command = secret && aliasPattern.test(secret.alias)
    ? '/Applications/MindNova.app/Contents/Helpers/deepmind-engine app.research pair ' + secret.alias : '';

  useEffect(() => {
    const expires = connections.filter(c => c.state === 'active' || c.state === 'paused')
      .map(c => Date.parse(c.expiresAt)).filter(t => t > clock);
    if (!expires.length) return;
    const refresh = () => tick(Date.now());
    const timer = setTimeout(refresh, Math.min(2_147_000_000, Math.max(0, Math.min(...expires) - Date.now() + 10)));
    window.addEventListener('visibilitychange', refresh);
    return () => { clearTimeout(timer); window.removeEventListener('visibilitychange', refresh); };
  }, [connections, clock]);

  useEffect(() => {
    if (!secret) return;
    if (!online || readOnly || (!active && !writing) || (active && (active.state !== 'active' || active.paired))) {
      issue(undefined); return;
    }
    const expiry = () => { if (Date.now() >= secret.until) issue(undefined); };
    const timer = setTimeout(expiry, Math.max(0,secret.until - Date.now() + 10));
    window.addEventListener('visibilitychange', expiry);
    return () => { clearTimeout(timer); window.removeEventListener('visibilitychange', expiry); };
  }, [secret, active, readOnly, writing, online]);

  const update = async (task: () => Promise<void>) => {
    if (busy.current || writing || readOnly) return;
    busy.current = true;
    lock(true); report('');
    try { await task(); reload(); }
    catch (cause) { report(errorText(cause, '未收到确认，请刷新后核对连接。')); }
    finally { busy.current = false; ask(''); lock(false); }
  };
  const submit = () => update(async () => {
    if (!valid || !online) return;
    const now = Date.now();
    const reply = await pair(item.id, { client: client.trim(), alias, permissions: grants, days: Number(days) });
    issue({ id: reply.id, code: reply.code, until: now + Math.min(reply.seconds || 300,300) * 1000, alias });
    edit(false); name(''); rename(''); select([]); age('7');
  });
  const manage = (id: string, action: 'pause' | 'resume' | 'revoke') => update(async () => {
    const result = await updatePair(id, action);
    if (result.syncWarning) report(action === 'revoke' ?
      '连接已撤销，本机待办清理未确认。请在原会话核对，必要时用 app.research sync unbind 清理绑定。' :
      '连接权限已更新，本机待办尚未确认。请刷新核对同步状态。');
    if (secret?.id === id) issue(undefined);
  });
  return <div className="rs-scroll">
    <p className="rs-caption">仅限「{item.title}」。不授权发布、删除、付费或访问其他资料。</p>
    <p className="rs-caption">配对需要能在这台 Mac 上运行命令的工具。普通网页助手可通过 MTL 文件交接，无需配对。</p>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {!online && <p className="warning-banner" role="status">本机工具连接暂不可用，可以继续用文件接入。</p>}
    {!readOnly && (!editing || !online) && !show &&
      <button type="button" className="button secondary" disabled={writing || !online}
        onClick={() => { edit(true); report(''); ask(''); }}>新建连接</button>}
    {show && secret && <div className="rs-notice rs-pair" role="status">
      <strong>在本机完成配对</strong>
      <p>在本机终端运行下方命令，按提示输入短码。输入时不会显示字符。请勿将短码放进命令、聊天或网页。</p>
      <code>{command}</code>
      <CopyButton text={() => command} label="复制命令" />
      <p>短码只显示这一次，5 分钟有效。完成后点下方按钮核对状态。</p>
      <div className="rs-row"><code>{secret.code}</code>
        <button className="text-button" onClick={() => { issue(undefined); reload(); }}>隐藏短码并核对状态</button>
      </div>
    </div>}
    {editing && online && !readOnly && <div className="rs-notice">
      <div className="rs-ranges">
        <label>客户端名称<input autoComplete="off" maxLength={64} disabled={writing} placeholder="便于自己辨认"
          value={client} onChange={event => name(event.target.value)} /></label>
        <label>连接别名<input autoComplete="off" autoCapitalize="off" autoCorrect="off" maxLength={32}
          disabled={writing} value={alias} onChange={event => rename(event.target.value)} placeholder="study-notes" /></label>
        <label>有效天数<input type="number" min="1" max="90" value={days} disabled={writing} onChange={event => age(event.target.value)} /></label>
      </div>
      <p className="rs-caption">别名为 2–32 位，用小写字母开头，可加数字或短横线。有效期 1–90 天。</p>
      <p className="rs-caption">客户端名称仅方便辨认。凭据保存在当前 macOS 账户下。能使用同一凭据的程序共享这些权限。</p>
      <fieldset disabled={writing}>
        <legend>只授予需要的权限</legend>
        {(['append','read','source'] as const).map(key => <label key={key}>
          <input type="checkbox" disabled={key === 'source' && !grants.includes('read')}
            checked={grants.includes(key)} onChange={event => select(event.target.checked ? [...grants,key] :
              grants.filter(value => value !== key && !(key === 'read' && value === 'source')))} />
          {scopes[key]} · {key === 'append' ? '能预览和追加，不自动获得历史读取权' :
            key === 'read' ? '可逐页读取本脉络全部标题、摘要和关联，单选即为只读' : '需先允许读取背景，可按条回读已保留的原话片段'}
        </label>)}
      </fieldset>
      <div className="rs-actions">
        <button className="button secondary" disabled={writing} onClick={() => { edit(false); select([]); }}>取消</button>
        <button className="button primary" disabled={!valid || writing} onClick={() => void submit()}>授权并生成短码</button>
      </div>
    </div>}
    {showSync && !sync.rows && <p className={sync.error ? 'rs-note' : 'rs-caption'}>
      {sync.error || '正在读取本机同步状态…'}
    </p>}
    {connections.map(row => {
      const expiry = Date.parse(row.expiresAt);
      const expired = row.state !== 'revoked' && Number.isFinite(expiry) && expiry <= Date.now();
      const state = expired ? 'expired' : row.state;
      return <article key={row.id} className="rs-row-entry">
        <div className="rs-row">
          <strong>{row.client} · {row.alias}</strong>
          <span className="rs-tag">{state === 'active' && !row.paired ? '尚未配对' : states[state]}</span>
        </div>
        <p>{row.permissions.map(key => scopes[key]).join(' · ')} · 有效至 {stamp(row.expiresAt)}</p>
        {showSync && pairedForSync(row) && <SyncPanel connection={{...row, state}} online={online} sync={sync}
          disabled={writing || Boolean(sync.busy) || sync.refreshing || editing || !!confirm} />}
        {!readOnly && (!editing || !online) && (state === 'active' || state === 'paused') &&
          (confirm === row.id ? <div className="rs-confirm">
            <p>撤销后清除这个连接的会话绑定和待办，需重新配对。已接入的材料仍在，已交给对方的内容无法收回。</p>
            <div className="rs-actions">
              <button disabled={writing} className="button secondary" onClick={() => ask('')}>取消</button>
              <button disabled={writing} className="button danger-button" onClick={() => void manage(row.id,'revoke')}>确认撤销连接</button>
            </div>
          </div> : <div className="rs-actions">
            <button disabled={writing} className="text-button" onClick={() => void manage(row.id,state === 'active' ? 'pause' : 'resume')}>
              {state === 'active' ? '暂停连接' : '恢复连接'}
            </button>
            <button className="text-button rs-danger" disabled={writing} onClick={() => ask(row.id)}>撤销连接</button>
          </div>)}
      </article>;
    })}
    {!editing && !show && !connections.length && <p className="empty-panel">还没有连接。没有工具权限的助手也可以通过文件交接。</p>}
    {!editing && <p className="rs-caption">配对后由客户端发起操作。接续会话需要同一连接同时拥有追加和读取背景权限。短码遗失或过期，请撤销未配对的连接后重新创建。</p>}
    {!readOnly && <details className="rs-caption">
      <summary>重新配对时提示别名已保存？</summary>
      <p>撤销、到期或恢复备份后，终端仍可能保留旧凭据。可换用新别名。确需沿用时，先确认旧授权已失效，再用本机命令 app.research forget 清理旧凭据及其同步待办。此命令不会撤销应用里的授权。</p>
    </details>}
  </div>;
}
