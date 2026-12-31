import { useEffect, useId, useRef, useState } from 'react';
import { errorText, getModelProfiles, getModelSettings } from '../../shared/api';
import { modelChanged } from '../../shared/modelRevision';
import { originOf, profileFor, settingsFrom } from '../../shared/profileTemplate';
import type { ModelProfile, ModelSettings } from '../../shared/types';
import { useRead } from '../../shared/useRead';
import { selectChat, supportsChat } from './chatChoice';

interface Props {
  label: string;
  settings: ModelSettings | null;
  manage: () => void;
  saved: (settings: ModelSettings) => void;
}

export function ChatPicker({ label, settings, manage, saved }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [open, show] = useState(false);
  const [busy, saving] = useState(false);
  const [issue, warn] = useState('');
  const { data, error } = useRead([open, settings?.version], getModelProfiles, '读取模型失败', !open);
  const current = data && profileFor(data, 'chat');
  const stale = data && data.version !== settings?.version;
  useEffect(() => {
    const owner = host.current?.ownerDocument;
    if (!open || !owner) return;
    const outside = (e: Event) => {
      if (!host.current?.contains(e.target as Node)) show(false);
    };
    owner.addEventListener('pointerdown', outside, true);
    owner.addEventListener('focusin', outside);
    return () => {
      owner.removeEventListener('pointerdown', outside, true);
      owner.removeEventListener('focusin', outside);
    };
  }, [open]);

  async function pick(profile: ModelProfile) {
    if (!data || data.locked || busy || stale || !profile.ready || current?.id === profile.id) return;
    saving(true);
    warn('');
    try {
      const next = await selectChat(data, profile.id);
      const fresh = await getModelSettings().catch(() => undefined);
      saved(fresh && fresh.version !== undefined && fresh.version >= next.version ? fresh : settingsFrom(next));
      modelChanged();
      show(false);
    } catch (cause) {
      warn(errorText(cause, '切换失败，请重试'));
      show(true);
    } finally {
      saving(false);
    }
  }

  return <div className="chat-picker" ref={host} onKeyDown={event => {
    if (event.key === 'Escape' && open) {
      event.stopPropagation();
      event.preventDefault();
      show(false);
      trigger.current?.focus();
    }
  }}>
    <button ref={trigger} type="button" className="chat-picker-toggle" aria-expanded={open} data-model-back={open || undefined}
      aria-controls={open ? id : undefined} aria-label={'切换对话模型 · ' + label}
      onClick={() => {
        if (!settings) return manage();
        warn('');
        show(!open);
      }}>
      <span className="settings-model">{label}</span><span aria-hidden="true">{open ? '⌄' : '⌃'}</span>
    </button>
    {open && <div className="chat-choices" id={id} role="group" aria-label="对话模型" aria-busy={busy}>
      {!data && !error && <span role="status">正在读取…</span>}
      {data?.profiles.filter(supportsChat).map(p =>
        <button key={p.id} type="button" aria-pressed={current?.id === p.id}
          disabled={busy || data.locked || !!stale || !p.ready} onClick={() => void pick(p)}>
          <strong>{current?.id === p.id && '✓ '}{p.chatModel || p.model || p.name}</strong>
          <small>{!p.ready ? '缺少密钥' : [p.name !== p.model && p.name, originOf(p.baseUrl)].filter(Boolean).join(' · ')}</small>
        </button>)}
      {(error || issue || stale || data?.locked) && <span role="alert">
        {error || issue || (stale ? '配置已变更，请重新加载设置' : '启动配置已锁定')}
      </span>}
      <button type="button" className="text-button" disabled={busy} onClick={() => { show(false); manage(); }}>管理模型…</button>
    </div>}
  </div>;
}
