import { onPhone } from '../../shared/shell';
import { completeMessages } from '../../shared/completeMessages';
import { useState } from 'react';
import { Thinking } from '../../shared/Thinking';
import type { DiagramCandidate, DiagramKind, DiagramMode, DiagramPreview, Message } from '../../shared/types';
import { diagramKinds, diagramLabels, messageLabel } from './presentation';

interface OptionsProps {
  candidate: DiagramCandidate;
  profile: DiagramPreview['model'];
  initial: DiagramKind;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onStop: () => void;
  onGenerate: (type: DiagramKind, mode: DiagramMode) => void;
}

export function DiagramOptions({ candidate, initial, profile, busy, error, onCancel, onStop, onGenerate }: OptionsProps) {
  const [type, setType] = useState(initial);
  const [mode, setMode] = useState<DiagramMode>('local');
  return (
    <div className="diagram-stack">
      <h3>用下面 {candidate.sources.length} 段原文生成{diagramLabels[type]}</h3>
      <div className="diagram-material" role="region" aria-label="确认范围" tabIndex={0}>
        {candidate.sources.map((source) => (
          <div key={source.messageId}>
            <strong>{messageLabel(source)}{source.truncated && ' · 仅取开头部分'}</strong>
            <p>{source.text}</p>
          </div>
        ))}
      </div>
      {candidate.sources.some((source) => source.truncated) && (
        <p className="warning-banner">长消息仅使用上面列出的文字。如需其他段落，请取消后在对话中选中原文。</p>
      )}
      <div className="diagram-selects">
        <label>
          图种
          <select disabled={busy} value={type} onChange={(event) => setType(event.target.value as DiagramKind)}>
            {diagramKinds.map((key) => <option key={key} value={key}>{diagramLabels[key]}</option>)}
          </select>
        </label>
        <label>
          绘制方式
          <select disabled={busy || !profile.available} value={mode} onChange={(event) => setMode(event.target.value as DiagramMode)}>
            <option value="local">本地绘制</option>
            {profile.available && <option value="model">模型绘制</option>}
          </select>
        </label>
      </div>
      {onPhone ? !profile.available && <p className="notice-banner">未配置图示模型</p> : mode === 'model' ? (
        <p className={profile.remote ? 'warning-banner' : 'notice-banner'}>
          仅向{profile.remote ? '远程' : '本机'}模型「{profile.name} · {profile.model}」发送以上原文，最多调用 {profile.maxCalls} 次。
          {profile.remote && '可能产生费用。'}
        </p>
      ) : (
        <p className="notice-banner">按原文结构在本地绘制，不调用模型。{!profile.available && '当前未配置可用的图示模型。'}</p>
      )}
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="diagram-actions">
        {busy ? <>
          <Thinking label="正在绘制…" />
          <button className="button secondary" type="button" onClick={onStop}>停止绘制</button>
        </> : <>
          <button className="button secondary" type="button" onClick={onCancel}>取消</button>
          <button className="button primary" type="button" onClick={() => onGenerate(type, mode)}>确认生成</button>
        </>}
      </div>
    </div>
  );
}

export function MessagePicker({ messages, onApply, onCancel }: {
  messages: Message[]; onApply: (ids: string[]) => void; onCancel: () => void;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const options = completeMessages(messages);
  return (
    <div className="diagram-stack">
      <h3>选择消息 · {picked.length} / 8</h3>
      <div className="diagram-picker">
        {options.map((message) => {
          const selected = picked.includes(message.id);
          return (
            <label key={message.id}>
              <input type="checkbox" checked={selected} disabled={!selected && picked.length >= 8}
                onChange={() => setPicked(selected ? picked.filter((id) => id !== message.id) : [...picked, message.id])} />
              <span><strong>{messageLabel(message)}</strong>{message.content}</span>
            </label>
          );
        })}
        {!options.length && <p className="empty-note">暂时还没有完整问答。</p>}
      </div>
      <div className="diagram-actions">
        <button className="button secondary" type="button" onClick={onCancel}>取消</button>
        <button className="button primary" type="button" disabled={!picked.length}
          onClick={() => onApply(options.map((item) => item.id).filter((id) => picked.includes(id)))}>
          在选中消息中查找
        </button>
      </div>
    </div>
  );
}
