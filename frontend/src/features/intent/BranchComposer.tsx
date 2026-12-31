import { memo, useLayoutEffect, useRef, useState } from 'react';
import { onPhone } from '../../shared/shell';
import { isComposingKey } from '../../shared/keyboard';
import { quote, TITLE_LIMIT } from '../../shared/text';
import { questionTitle } from '../../shared/words';
import { Composer, type ComposerControls } from '../conversation/Composer';
import { Markdown } from '../conversation/Markdown';
import type { BranchPad } from './useIntentEngine';
import { failureText } from './jobs';
import './intent.css';

export const Original = memo(function Original({ text, selected }: { text: string; selected: boolean }) {
  const [expanded, setExpanded] = useState(false);
  // 划词保持逐字一致。整条回答只在展开时解析 Markdown，永远不再次执行回答里的网页或图示。
  const body = selected ? text : <Markdown text={text} />;
  if (onPhone ? text.length <= 28 && !text.includes('\n') : text.length <= 92 && text.split('\n').length <= 3) {
    return <blockquote className="intent-source">{body}</blockquote>;
  }
  const lead = text.trimStart().slice(0, 128).split('\n', 1)[0];
  return <details className="intent-source" onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary>
      <span>{selected ? lead : lead.replace(/^#{1,6}\s+/, '').replace(/\*\*([^*]+)\*\*/g, '$1')}</span>
      <span className="intent-more">{selected ? '选区' : '全文'}</span>
      <span className="intent-less">收起</span>
    </summary>
    <blockquote>{expanded ? body : null}</blockquote>
  </details>;
});

interface Props {
  pad: BranchPad;
  controls: ComposerControls;
  note?: string;
}

/** 引文是来源，不参与草稿编辑。切换虚节点时只换当前草稿，父节点草稿始终由原输入框管理。 */
export function BranchComposer({ pad, controls, note }: Props) {
  const { answer, selection, pick, draft, draftKey } = pad;
  const submitted = useRef(false);
  const choices = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // 点图或恢复草稿时只移动方向条，保留原文滚动位置和输入焦点。
    const list = choices.current;
    const active = list?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!list || !active) return;
    const reveal = () => {
      const box = list.getBoundingClientRect(), item = active.getBoundingClientRect();
      if (!box.width || !item.width) return;
      if (item.left < box.left || item.width > box.width) list.scrollLeft += item.left - box.left - 4;
      else if (item.right > box.right) list.scrollLeft += item.right - box.right + 4;
    };
    reveal();
    if (!onPhone) return;
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    observer.observe(active);
    return () => observer.disconnect();
  }, [pad.key, draftKey, pick?.id, pad.detached.length]);
  const typed = draft?.text ?? '';
  const automatic = questionTitle(typed, TITLE_LIMIT);
  const title = draft?.title ?? automatic;
  const question = pad.suggestion;
  const edit = (text: string, name = draft?.title) => {
    pad.edit(pad.key, draftKey, {text, title:name});
  };
  const commit = (send: boolean) => {
    if (submitted.current || (send && !typed.trim())) return;
    const name = title.trim() || automatic;
    if (!name) return;
    submitted.current = true;
    const content = (selection ? quote(selection) : '') + typed;
    pad.accept(pad.key, name, content, send);
    queueMicrotask(() => { submitted.current = false; });
  };
  const waiting = pad.mapping || pad.thinking;
  const status = failureText(pad.failure) ?? (pad.failed && pad.mapFailed ? '预测未完成，可以直接提问'
    : pad.mapFailed ? '未能获取分支方向' : pad.failed && !pick ? '未能获取首问'
    : typed ? (onPhone ? '' : '提问后创建新分支')
    : pad.empty ? (onPhone ? '暂无建议' : '暂无建议，可以直接提问或换个选区') : '');
  const toolbar = <div className="intent-tools">
    <div className="intent-head">
      <span>从 #{answer.seq} 分支</span>
      <input aria-label="分支标题" value={title} maxLength={TITLE_LIMIT} placeholder="用首问命名"
        title="自动使用第一个问题，也可以在这里改名"
        onChange={event => edit(typed,event.target.value)}
        onBlur={() => { if (draft && draft.title !== undefined && !draft.title.trim()) {
          pad.edit(pad.key, draftKey, { text:typed });
        } }}
        onKeyDown={event => {
          if (isComposingKey(event.nativeEvent)) return;
          if (event.key === 'Escape') pad.close();
        }} />
      <button className="text-button" type="button" disabled={!title.trim() && !automatic} onClick={() => commit(false)}
        title="只创建分支，保留草稿">创建分支</button>
      <button className="text-button" type="button" onClick={pad.close} aria-label="取消分支" title="返回原对话">×</button>
    </div>
    {!!(pad.rows.length || pad.detached.length) && <div ref={choices} className="intent-choices" role="group" aria-label="预测方向">
      <button type="button" aria-pressed={!draftKey} onClick={() => pad.pickItem()}>原问题</button>
      {pad.detached.length === 1 && <button type="button" aria-pressed={pad.detached[0] === draftKey}
        onClick={() => pad.pickItem(pad.detached[0])}>草稿 1</button>}
      {pad.detached.length > 1 && <select aria-label="未发送的分支草稿"
        value={pad.detached.includes(draftKey) ? draftKey : ''} onChange={e=>pad.pickItem(e.target.value)}>
        <option value="" disabled>草稿 · {pad.detached.length}</option>
        {pad.detached.map((id,i)=><option key={id} value={id}>{i+1} · {pad.draftLabel(id)}</option>)}
      </select>}
      {pad.rows.map(row => <button type="button" key={row.id} title={pad.shortcut}
        onContextMenu={event => pad.rejectItem(row,event)}
        aria-pressed={row === pick} onClick={event => pad.pickItem(row,event)}>{row.title}</button>)}
    </div>}
  </div>;
  const footer = status && <div className="intent-status">
    <span role="status" data-warning={!!pad.failure || undefined} title={note}>{status}</span>
  </div>;
  return <Composer
    quickSettings={controls.quickSettings} quickSaving={controls.quickSaving}
    phoneDraft={controls.phoneDraft && controls.phoneDraft+'/'+draftKey}
    offline={controls.offline} modelWait={controls.modelWait} onOpenSettings={controls.onOpenSettings}
    onCancel={pad.close} focusRequest={pad.focus} references={toolbar}
    value={typed} onChange={edit} onSend={() => commit(true)} mode={footer}
    branch={{ source:<Original text={selection ?? answer.content} selected={!!selection} />, close:pad.close,
      predictive:pad.predictive, hasOptions:!!pad.rows.length }}
    intent={{ busy:waiting, failed:pad.failed || pad.mapFailed, warning:pad.failure ? status : undefined,
      text:question, partial:pad.partial, stop:pad.stop, dismiss:pad.close, fill:() => {
      if (question && !typed && !pad.partial) edit(question);
    } }}
    error={undefined} waitingForHistory={false} generating={false} settingsError={false}
  />;
}
