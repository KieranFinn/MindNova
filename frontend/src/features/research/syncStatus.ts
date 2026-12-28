import type { Connection, SyncBinding, SyncDirectory } from '../../shared/api/research';

export function pairedForSync(row: Connection) {
  return row.paired && row.state !== 'revoked' && row.permissions.includes('read') && row.permissions.includes('append');
}

export function validSource(value: string) {
  return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value) && /[1-9a-f]/.test(value);
}

export function bindCommand(alias: string, origin: string | null | undefined, recovery: boolean) {
  if (!/^[a-z][a-z0-9-]{1,31}$/.test(alias) || !origin || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(origin)) return '';
  return '/Applications/MindNova.app/Contents/Helpers/deepmind-engine app.research sync bind ' +
    alias + ' --stream ' + origin + ' --consent' + (recovery ? ' --recovery' : '');
}

export function scopedBindings(value: SyncDirectory, stream: string) {
  if (value?.stream !== stream || !Array.isArray(value.bindings) ||
    value.bindings.some(row => !row || !row.connectionId || !row.id || row.mode !== 'on_demand' ||
      !Array.isArray(row.gaps) || !Array.isArray(row.pendingTurns) || !Number.isSafeInteger(row.gapCount))) {
    throw new Error('无法核对当前脉络的会话状态，请刷新。');
  }
  return value.bindings;
}

export function syncStatus(row: SyncBinding, state: Connection['state'], online: boolean) {
  const expired = state === 'expired' || row.state === 'expired';
  const blocked = expired || state === 'revoked' || row.state === 'denied';
  const suspended = state === 'paused' || row.connectionPaused;
  const paused = row.paused || row.state === 'paused';
  const conflict = row.state === 'conflict';
  const offline = !online || row.state === 'offline';
  const waiting = row.pending > 0 || row.staged > 0 || row.state === 'pending';
  const gaps = row.gapCount > 0 || row.unresolved > 0;
  const label = expired ? '权限已过期' : blocked ? '请核对授权' : suspended ? '连接已暂停' :
    paused ? '会话已暂停' : conflict ? '前序冲突，需核对' : offline ? '等待本机连接' :
    row.waitingReceipt > 0 ? '等待核对回执' : waiting ? '等待提交' : gaps ? '等待核对' : '按需检查';
  const editable = !blocked && !suspended;
  const canSend = editable && !paused && online && !conflict;
  const canExclude = editable && !paused;
  const guidance = conflict && canExclude ? [
    '重试不会自动合并。请在原会话按原请求号查回执，对照「接入凭据」里的最新批次。',
    ...(row.pendingTurns.length || row.gaps.length ? ['只想跳过一轮时，先核对该轮尚未入库，再选「单轮不记」。'] : []),
    '若其他来源已追加，先确认获准使用的原材料另有保留，再解除绑定并从最新批次重新绑定。解绑会清除本会话待办。',
  ] : [];
  return {
    label, paused, editable, conflict, waiting, gaps, canExclude, guidance,
    canResume: editable && paused && online,
    canRetry: canSend && (row.pending > row.staged || row.state === 'offline'),
    canFlush: canSend && row.staged > 0,
  };
}
