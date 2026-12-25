import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { errorText, getTimeline } from '../../shared/api';
import { useLeaving } from '../../shared/Linger';
import { Thinking } from '../../shared/Thinking';
import { dayLabel } from '../../shared/time';
import type { TimelineStep } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import { GraphView } from '../graph/GraphView';
import { StepDetail } from './StepDetail';
import { Timeline } from './Timeline';
import { buildFrames, toneOf, type Frame } from './frames';
import { usePlayer } from './usePlayer';

interface ReplayProps {
  regionId: string;
  regionName: string;
  /** 现在还在的节点，才能跳回对话。 */
  present: Record<string, unknown>;
  onOpen: (nodeId: string, messageId?: string) => void;
  onClose: () => void;
}

/** 整屏回放一个区域是怎么长成现在这样的。只看不改，也不调用模型。 */
export function Replay({ regionId, regionName, present, onOpen, onClose }: ReplayProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [steps, setSteps] = useState<TimelineStep[]>();
  const [error, setError] = useState('');
  const leaving = useLeaving();

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => { if (leaving) dialog.current?.close(); }, [leaving]);

  const load = useEvent(async () => {
    setError('');
    try {
      setSteps(await getTimeline(regionId));
    } catch (cause) {
      setError(errorText(cause, '演化记录读取失败'));
    }
  });
  useEffect(() => { void load(); }, [load]);
  const frames = useMemo(() => steps && buildFrames(steps), [steps]);

  return (
    <dialog
      ref={dialog}
      className={`replay ${leaving ? 'leaving' : ''}`}
      aria-hidden={leaving || undefined}
      aria-label="演化回放"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      {frames?.length ? <Player frames={frames} present={present} onOpen={onOpen} onClose={onClose} /> : (
        <>
          <ReplayHeader title={regionName} onClose={onClose} />
          <div className={`center-state ${error ? 'error-text' : ''}`} role={error ? 'alert' : 'status'}>
            {error || (frames ? '还没有可以回放的内容。' : <Thinking label="正在读取演化记录…" />)}
            {error && <button className="text-button" onClick={() => void load()}>重试</button>}
          </div>
        </>
      )}
    </dialog>
  );
}

function ReplayHeader({ title, note = '', onClose }: { title: string; note?: string; onClose: () => void }) {
  return (
    <header className="replay-header">
      <h2>{title}</h2>
      <span className="muted">{note}</span>
      <button className="button secondary" onClick={onClose}>退出回放</button>
    </header>
  );
}

function Player({ frames, present, onOpen, onClose }: Pick<ReplayProps, 'present' | 'onOpen' | 'onClose'> & { frames: Frame[] }) {
  const player = usePlayer(frames.length);
  const { index, playing, speed, seek } = player;
  const [picked, setPicked] = useState<{ nodeId: string; index: number } | null>(null);
  const frame = frames[index];
  // 换到别的步，就回到“这一步”
  const pickedId = picked?.index === index ? picked.nodeId : null;
  const place = pickedId ?? (frame.step.kind === 'branch' ? frame.step.data.parent : frame.step.nodeId);

  const pick = useEvent((nodeId: string) => {
    seek(index); // 停下来看
    setPicked({ nodeId, index });
  });
  const open = useEvent((nodeId: string, messageId?: string) => {
    onClose();
    onOpen(nodeId, messageId);
  });
  const first = dayLabel(frames[0].step.at);
  const latest = dayLabel(frames[frames.length - 1].step.at);

  return (
    <>
      <ReplayHeader title={frame.regionName} note={`${first === latest ? first : `${first} 到 ${latest}`}，共 ${frames.length} 步`} onClose={onClose} />
      <div
        className="replay-body"
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          seek(index + (event.key === 'ArrowLeft' ? -1 : 1));
        }}
      >
        <StepList frames={frames} index={index} onSeek={seek} />
        <GraphView
          scene={`${index}`}
          cast="replay"
          nodes={frame.nodes}
          positions={frame.positions}
          activeNodeId={pickedId ?? frame.focusId}
          glide={playing ? 500 / speed : 350}
          onSelect={pick}
        />
        <StepDetail
          frames={frames}
          index={index}
          pickedId={pickedId}
          onBack={() => setPicked(null)}
          onOpen={place && present[place] ? open : undefined}
        />
        <Timeline frames={frames} player={player} />
      </div>
    </>
  );
}

const StepList = memo(function StepList({ frames, index, onSeek }: { frames: Frame[]; index: number; onSeek: (index: number) => void }) {
  return (
    <ol className="replay-steps" aria-label="全部步骤">
      {frames.map((frame, position) => (
        <StepRow key={frame.step.seq} frame={frame} position={position} current={position === index} onSeek={onSeek} />
      ))}
    </ol>
  );
});

const StepRow = memo(function StepRow({ frame, position, current, onSeek }: {
  frame: Frame; position: number; current: boolean; onSeek: (index: number) => void;
}) {
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => { if (current) row.current?.scrollIntoView({ block: 'nearest' }); }, [current]);
  return (
    <li ref={row}>
      <button className={`tone-${toneOf(frame.step)}`} aria-current={current ? 'step' : undefined} onClick={() => onSeek(position)}>
        <span>{frame.headline}</span>
        {frame.step.kind === 'ask' && frame.step.texts[0] && <small>{frame.step.texts[0]}</small>}
      </button>
    </li>
  );
});
