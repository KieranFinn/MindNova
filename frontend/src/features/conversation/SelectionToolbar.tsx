import { completeMessages } from '../../shared/completeMessages';
import { useEffect, useState, type RefObject } from 'react';
import { CopyButton } from '../../shared/CopyButton';
import { onPhone } from '../../shared/shell';
import type { Anchor, DiagramSelection, Message } from '../../shared/types';

interface SelectionToolbarProps {
  /** 工具条相对它定位，所以会跟着内容一起滚动。 */
  container: RefObject<HTMLElement>;
  nodeId: string;
  messages: Message[];
  onQuote?: (text: string) => void;
  onBranch?: (anchor: Anchor, text: string, occurrence?:number) => void;
  onDiagram?: (selection: DiagramSelection) => void;
}

interface Selected {
  text: string;
  occurrence: number;
  messageId: string;
  left: number;
  top: number;
}

/** 读出当前选中的文字。跨了两条消息、或者选的不是正文，都不算。 */
function readSelection(container: HTMLElement): Selected | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const common = range.commonAncestorContainer;
  const element = common instanceof Element ? common : common.parentElement;
  const markdown = element?.closest('.markdown');
  const messageId = markdown?.closest<HTMLElement>('[data-message-id]')?.dataset.messageId;
  const text = selection.toString().trim();
  if (!markdown || !messageId || !text || !container.contains(common)) return null;
  // 相同表头或段落可能出现多次。只传出现序号，选区之外的文字留在本机。
  let occurrence = 0;
  if (!/[\t\n\r]/.test(text)) {
    const before = range.cloneRange();
    before.selectNodeContents(markdown);
    before.setEnd(range.startContainer,range.startOffset);
    const prefix = before.toString();
    for (let at = prefix.indexOf(text); at !== -1; at = prefix.indexOf(text,at+text.length)) occurrence++;
  }
  if (onPhone) return { text, occurrence, messageId, left: 0, top: 0 };
  const rect = range.getBoundingClientRect();
  const origin = container.getBoundingClientRect();
  const half = Math.min(134, origin.width / 2);
  const middle = rect.left + rect.width / 2 - origin.left;
  return {
    text, occurrence,
    messageId,
    left: Math.min(Math.max(middle, half), Math.max(half, origin.width - half)),
    top: rect.top - origin.top,
  };
}

/** 选中回答里的一句话，就能复制、引用，或者只针对这句话开一个分支。 */
export function SelectionToolbar({ container, nodeId, messages, onQuote, onBranch, onDiagram }: SelectionToolbarProps) {
  const [selected, setSelected] = useState<Selected | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      clearTimeout(timer);
      if (window.getSelection()?.isCollapsed) setSelected(null);
      // 等手停下来再出现，拖选的过程中不挡着文字
      else timer = setTimeout(() => setSelected(container.current && readSelection(container.current)), 180);
    };
    document.addEventListener('selectionchange', changed);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('selectionchange', changed);
    };
  }, [container]);

  useEffect(() => setSelected(null), [nodeId]);

  if (!selected) return null;
  const source = messages.find((message) => message.id === selected.messageId);
  const close = () => {
    window.getSelection()?.removeAllRanges();
    setSelected(null);
  };

  return (
    <div
      className="selection-toolbar"
      role="toolbar"
      aria-label="选中文字的操作"
      style={onPhone ? undefined : { left: selected.left, top: selected.top }}
      // 按钮不抢焦点，否则一点下去选区就没了
      onMouseDown={(event) => event.preventDefault()}
    >
      <CopyButton text={() => selected.text} />
      {onQuote && <button type="button" className="text-button" onClick={() => { onQuote(selected.text); close(); }}>引用</button>}
      {onDiagram && source && completeMessages(messages).includes(source) && (
        <button type="button" className="text-button"
          onClick={() => { onDiagram({ messageId: source.id, text: selected.text }); close(); }}>
          画图
        </button>
      )}
      {onBranch && source?.role === 'assistant' && source.status === 'completed' && (
        <button
          type="button"
          className="text-button branch-button"
          onClick={() => {
            void onBranch({ nodeId: source.nodeId, messageId: source.id }, selected.text, selected.occurrence);
            close();
          }}
        >
          就这句分支
        </button>
      )}
    </div>
  );
}
