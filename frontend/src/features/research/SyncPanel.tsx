import { useState } from 'react';
import type { Connection, SyncBinding, SyncCommand } from '../../shared/api/research';
import { stamp } from './records';
import { bindCommand, syncStatus, validSource } from './syncStatus';
import type { useSyncDirectory } from './useSyncDirectory';
import './sync.css';

interface Props {
  connection: Connection;
  online: boolean;
  disabled: boolean;
  sync: ReturnType<typeof useSyncDirectory>;
}

function BindThread({ connection, online, disabled, sync }: Props) {
  const [editing, edit] = useState(false);
  const [thread, setThread] = useState('');
  const [recovery, allowRecovery] = useState(false);
  const [consent, authorize] = useState(false);
  const valid = validSource(thread.trim());
  const command = bindCommand(connection.alias, sync.origin, recovery);
  const reset = () => { edit(false); setThread(''); allowRecovery(false); authorize(false); };
  const submit = async () => {
    if (disabled || !valid || !consent || !online) return;
    if (await sync.change({
      action: 'bind', connectionId: connection.id, host: 'codex', thread: thread.trim(), recovery, consent: true,
    })) reset();
  };
  if (!editing) return <div className="rs-row">
    <span className="rs-caption">未绑定会话 · 仅手动接入</span>
    <button type="button" disabled={!online || disabled} className="text-button" onClick={() => edit(true)}>绑定会话</button>
  </div>;
  return <div className="rs-notice rs-sync-form">
    <strong>将一个 Codex 会话绑定到 {connection.alias}</strong>
    <p>请核对原会话，分叉和子任务不继承绑定。</p>
    {command && <details>
      <summary>在原会话绑定，无需复制会话 ID</summary>
      <p>核对下方保存范围后，可只在原会话的本机命令环境运行这条授权命令，随后刷新。不要把它转给其他会话。</p>
      <code>{command}</code>
      <p className="rs-caption">{recovery ? '当前已选择允许暂存和补交。' : '此命令只允许即时提交，不暂存待交正文。'}</p>
    </details>}
    <details>
      <summary>如何在本机核对会话 ID？</summary>
      <p>只在原会话的本机命令环境运行下方命令，核对返回的 thread 字段。不要把结果发到聊天或共享文件。
        如果无法确认原会话，请继续手动接入。</p>
      <code>/Applications/MindNova.app/Contents/Helpers/deepmind-engine app.research sync identity --show-thread</code>
    </details>
    <label>Codex 原会话 ID<input autoComplete="off" autoCapitalize="off" spellCheck={false} disabled={disabled}
      value={thread} onChange={e => { setThread(e.target.value); authorize(false); }} /></label>
    {thread.trim() && !valid && <p className="rs-note">请使用原会话的完整 UUID，保留短横线。</p>}
    <p>当前助手按已有权限读取背景、提交研究变化和短摘。本机只按会话指纹核对进度，不扫描其他会话。</p>
    <p>绑定不会启用自动回调。由助手在可用时调用本机工具。应用不另调模型，宿主整理内容可能消耗额度。</p>
    <fieldset disabled={disabled}>
      <legend>保存范围</legend>
      <label><input type="checkbox" checked={recovery} onChange={e => { allowRecovery(e.target.checked); authorize(false); }} />
        允许在本机暂存待交的短摘与变化，供阶段提交和断线补交。满 7 天后下次处理时清理。</label>
      {!recovery && <p className="rs-caption">默认只即时提交，未确认时保留位置供核对，不在本机暂存待交正文。</p>}
      <label><input type="checkbox" checked={consent} disabled={!valid}
        onChange={e => authorize(e.target.checked)} />我确认这是要接续的会话，同意以上范围</label>
    </fieldset>
    <div className="rs-actions">
      <button type="button" className="button secondary" disabled={disabled} onClick={reset}>取消</button>
      <button type="button" className="button primary" disabled={disabled || !online || !consent || !valid}
        onClick={() => void submit()}>确认绑定此会话</button>
    </div>
  </div>;
}

function Progress({ row }: {row: SyncBinding}) {
  return <div className="rs-sync-progress">
    <p>从第 {row.startTurn} 轮后接续 · 已观察到第 {row.observed} 轮 · 连续检查到第 {row.checked} 轮（含排除）</p>
    {(row.pending > 0 || row.excluded > 0) && <p>
      {row.pending > 0 && '待交 ' + row.pending + ' 轮（暂存 ' + row.staged + ' 轮，待核对回执 ' + row.waitingReceipt + ' 轮）'}
      {row.excluded > 0 && '已排除 ' + row.excluded + ' 轮'}
    </p>}
    {row.gapCount > 0 && <p className="rs-note">
      待核对第 {row.gaps.join('、')} 轮{row.gaps.length < row.gapCount && '等，共 ' + row.gapCount + ' 轮'}。
      缺少依据时等待原会话核对。
    </p>}
    {row.unresolved > 0 && <p className="rs-note">另有 {row.unresolved} 个事件尚未确定轮次。</p>}
    {row.lastReceipt ? <>
      <p>最近一次回执对应第 {row.confirmed} 轮 · 当时版本 {row.revision} · 条目位置 {row.cursor}</p>
      {row.lastDelayMs !== null && <p>从登记待办到收到回执约 {Math.ceil(row.lastDelayMs / 1000)} 秒</p>}
      <details><summary>查看回执编号</summary><code>{row.lastReceipt}</code></details>
    </> : <p>此绑定还没有提交回执。既有材料可在「接入凭据」中核对。</p>}
    <p className="rs-caption">{row.recovery ? '已允许本机暂存待交变化和断线补交。' : '仅即时提交，丢失回执时核对原请求。'}
      暂停期间不采集，排除后不自动回填。</p>
  </div>;
}

function BoundThread({ row, connection, online, disabled, sync }: Props & {row: SyncBinding}) {
  const [confirm, ask] = useState<'unbind' | 'exclude'>();
  const [turn, choose] = useState('');
  const state = syncStatus(row, connection.state, online);
  const selectable = [...new Set([...row.gaps, ...row.pendingTurns])].sort((a, b) => a - b);
  const issue = (action: Exclude<SyncCommand['action'], 'bind'>) => {
    if (disabled) return;
    const target = { connectionId: connection.id, bindingId: row.id };
    const command: SyncCommand = action === 'exclude' ? { ...target, action, turn: turn ? Number(turn) : undefined } :
      { ...target, action };
    ask(undefined);
    choose('');
    void sync.change(command);
  };
  const verified = row.lastReceipt && row.lastSuccess;
  return <details className="rs-sync-details">
    <summary>
      <strong>{state.label}</strong> · <bdi>{row.host}</bdi> · 指纹 <bdi>{row.threadTag}</bdi>
      {row.excludeNext && ' · 下一轮不记'}
      {row.pending > 0 && ' · 待交 ' + row.pending + ' 轮'}
      {row.gapCount > 0 && ' · 待核对 ' + row.gapCount + ' 轮'}
      {verified && <span>最近已保存 {row.lastAccepted} 条 · {stamp(row.lastSuccess)}</span>}
    </summary>
    <p className="rs-caption">仅此会话。自动回调尚未验证，等待原会话下次调用本机工具。</p>
    <Progress row={row} />
    {state.guidance.length > 0 && <div className="rs-sync-progress rs-note">
      {state.guidance.map(step => <p key={step}>{step}</p>)}
    </div>}
    {confirm ? <div className="rs-confirm">
      {confirm === 'unbind' ? <>
        <p>解绑会清除本会话{row.pending ? '的 ' + row.pending + ' 轮' : ''}待办，保留配对权限和已接入记录。</p>
        {row.waitingReceipt > 0 && <p>仍有 {row.waitingReceipt} 轮回执待核对，请先查明是否已保存。</p>}
        {row.pending > 0 && <p>请先确认获准使用的原材料另有保留。</p>}
      </> : <>
        <label>这一次不记
          <select value={turn} disabled={disabled} onChange={e => choose(e.target.value)}>
            {!row.excludeNext && <option value="">下一轮</option>}
            {selectable.map(n => <option key={n} value={n}>第 {n} 轮</option>)}
          </select>
        </label>
        <p>跳过这轮，今后不自动回填。若已在途，将先核对原回执。已接入的记录保留。</p>
      </>}
      <div className="rs-actions">
        <button type="button" className="button secondary" disabled={disabled} onClick={() => ask(undefined)}>取消</button>
        <button type="button" className="button danger-button" disabled={disabled ||
          (confirm === 'exclude' && (!state.canExclude || (turn ? !selectable.includes(Number(turn)) : row.excludeNext)))}
          onClick={() => issue(confirm)}>{confirm === 'unbind' ? '确认解除绑定' : '确认本轮不记'}</button>
      </div>
    </div> : <div className="rs-actions">
      {state.editable && <button type="button" className="text-button" disabled={disabled || (state.paused && !state.canResume)}
        onClick={() => issue(state.paused ? 'resume' : 'pause')}>{state.paused ? '恢复会话' : '暂停会话'}</button>}
      {state.canExclude && (!row.excludeNext || selectable.length > 0) &&
        <button type="button" className="text-button" disabled={disabled}
          onClick={() => { choose(row.excludeNext ? String(selectable[0]) : ''); ask('exclude'); }}>单轮不记</button>}
      {state.canRetry && <button type="button" className="text-button" disabled={disabled}
        onClick={() => issue('retry')}>核对并重试</button>}
      {state.canFlush && <button type="button" className="text-button" disabled={disabled}
        onClick={() => issue('flush')}>提交暂存</button>}
      <button type="button" className="text-button rs-danger" disabled={disabled}
        onClick={() => ask('unbind')}>解除绑定</button>
    </div>}
  </details>;
}

export function SyncPanel(props: Props) {
  const { connection, sync } = props;
  const bindings = sync.rows?.filter(row => row.connectionId === connection.id);
  return <section className="rs-sync" aria-label={connection.alias + ' 的会话同步'}>
    {sync.issue?.id === connection.id && <div className="rs-row inline-error" role="alert">
      <span>{sync.issue.text}</span><button type="button" className="text-button" onClick={sync.dismiss}>收起</button>
    </div>}
    {sync.busy === connection.id && <p className="rs-caption" role="status">正在核对本机待办…</p>}
    {bindings?.map(row => <BoundThread key={row.id} {...props} row={row} />)}
    {bindings?.length === 0 && connection.state === 'active' && <BindThread {...props} />}
  </section>;
}
