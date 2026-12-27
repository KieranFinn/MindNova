import { useEffect, useMemo, useRef, useState } from 'react';
import { errorText, getTimeline } from '../../shared/api';
import { useLeaving } from '../../shared/Linger';
import { Thinking } from '../../shared/Thinking';
import { dayLabel } from '../../shared/time';
import type { TimelineStep } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import { project } from '../views/projection';
import { GraphView } from '../graph/GraphView';
import { StepDetail } from './StepDetail';
import { StepList } from './StepList';
import { Timeline } from './Timeline';
import { buildFrames, type Frame } from './frames';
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
      {frames?.length ? <Player regionId={regionId} frames={frames} present={present} onOpen={onOpen} onClose={onClose} /> : (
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

function Player({ regionId, frames, present, onOpen, onClose }: Omit<ReplayProps, 'regionName'> & { frames: Frame[] }) {
  const player = usePlayer(frames.length);
  const { index, playing, speed, seek } = player;
  const [picked, setPicked] = useState<{ nodeId: string; index: number } | null>(null);
  const frame = frames[index];
  const drawing = useMemo(() => {
    const kind = frame.step.kind;
    if (kind === 'view_tree' || kind === 'group' || kind === 'view_move' || kind === 'view_tidy') {
      const view = frame.views[frame.step.data.view];
      if (view) return project(frame.nodes, view, Object.values(frame.relations));
    }
    if (kind === 'relation_save' || kind === 'relation_remove') {
      return project(frame.nodes, {
        view: 'network', version: 0, template: 'all', primary: [], groups: [], positions: [], roots: [], pinned: {},
      }, Object.values(frame.relations));
    }
    return null;
  }, [frame]);
  // 换到别的步，就回到“这一步”
  const pickedId = picked?.index === index ? picked.nodeId : null;
  const place = pickedId ?? (frame.step.kind === 'branch' || frame.step.kind === 'extend' ? frame.step.data.parent : frame.step.nodeId);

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
          nodes={drawing?.nodes ?? frame.nodes}
          positions={drawing?.positions ?? frame.positions}
          wires={drawing?.wires}
          activeNodeId={pickedId ?? frame.focusId}
          glide={playing ? 500 / speed : 350}
          onSelect={id => { if (frame.nodes[id]) pick(id); }}
        />
        <StepDetail
          key={regionId}
          regionId={regionId}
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
