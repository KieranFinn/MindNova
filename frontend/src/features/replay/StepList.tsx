import { memo, useLayoutEffect, useRef } from 'react';
import { WindowRows, revealRow } from '../../shared/WindowRows';
import { toneOf, type Frame } from './frames';

interface ListProps {
  frames: Frame[];
  index: number;
  onSeek: (index: number) => void;
}

const ROW = 58;

export const StepList = memo(function StepList({ frames, index, onSeek }: ListProps) {
  const list = useRef<HTMLOListElement>(null);
  const selecting = useRef(false);
  const follow = () => {
    const box = list.current;
    const button = box?.querySelector<HTMLButtonElement>('[aria-current="step"]');
    if (!box || !button?.parentElement || !box.clientHeight) return;
    if (selecting.current) button.focus({ preventScroll: true });
    selecting.current = false;
    revealRow(box, button.parentElement);
  };
  useLayoutEffect(follow, [index, frames]);
  useLayoutEffect(() => {
    const size = new ResizeObserver(follow);
    size.observe(list.current!);
    return () => size.disconnect();
  }, []);

  return (
    <ol ref={list} className="replay-steps" aria-label="全部步骤" onKeyDown={e => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const page = Math.max(1, Math.floor(e.currentTarget.clientHeight / ROW));
      const keys: Record<string, number> = { Home: 0, End: frames.length - 1,
        ArrowUp: index - 1, ArrowDown: index + 1, ArrowLeft: index - 1, ArrowRight: index + 1,
        PageUp: index - page, PageDown: index + page };
      const next = keys[e.key];
      if (typeof next !== 'number') return;
      e.preventDefault();
      selecting.current = Math.max(0, Math.min(next, frames.length - 1)) !== index;
      onSeek(next);
    }}>
      <WindowRows list={list} rows={frames} pitch={ROW} keep={[index]} spacer="li">
        {(frame, position, total) => (
          <StepRow key={frame.step.seq} frame={frame} previous={frames[position - 1]} position={position}
            current={position === index} total={total} onSeek={onSeek} />
        )}
      </WindowRows>
    </ol>
  );
});

const StepRow = memo(function StepRow({ frame, previous, position, current, total, onSeek }: {
  frame: Frame; previous?: Frame; position: number; current: boolean; total?: number; onSeek: ListProps['onSeek'];
}) {
  const { step, headline } = frame;
  const sent = previous?.step;
  // 发问和答复是两个真实时点。紧挨着的同一问只列一次题干。
  const paired = sent?.kind === 'sent' && step.kind === 'ask' && sent.nodeId === step.nodeId
    && sent.data.question === step.data.question && sent.texts[0] === step.texts[0];
  const question = step.kind === 'study' ? step.data.hint :
    (step.kind === 'ask' || step.kind === 'sent') && step.texts[0];
  return (
    <li aria-setsize={total} aria-posinset={total ? position + 1 : undefined} style={total ? { height: ROW } : undefined}>
      <button className={'tone-' + toneOf(step)} aria-current={current ? 'step' : undefined} tabIndex={current ? 0 : -1}
        title={paired && question ? question : total ? headline : undefined} onClick={() => onSeek(position)}>
        <span>{headline}</span>
        {question && !paired && <small>{question}</small>}
      </button>
    </li>
  );
});
