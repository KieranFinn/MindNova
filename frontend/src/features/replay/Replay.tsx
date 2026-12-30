import { useRead } from '../../shared/useRead';
import { useEffect, useLayoutEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { PerchScope } from '../companion/Companion';
import { leave, visit } from '../companion/roam';
import { ArchiveBoard, useActivity } from './StudyDetail';
import { ReplayFinder } from './ReplayFinder';
import { ShareJourney } from './ShareJourney';
import { getTimeline } from '../../shared/api';
import { useModalLayer } from '../../shared/Modal';
import { Thinking } from '../../shared/Thinking';
import { dayLabel } from '../../shared/time';
import { useEvent } from '../../shared/useEvent';
import { project } from '../views/projection';
import { ExploreMap } from '../graph/ExploreMap';
import { StepDetail } from './StepDetail';
import { StepList } from './StepList';
import { Timeline } from './Timeline';
import { buildFrames, type Frame } from './frames';
import { usePlayer } from './usePlayer';

interface ReplayProps {
  target?: number;
  picked?: string;
  regionId: string;
  regionName: string;
  /** 现在还在的节点，才能跳回对话。 */
  present: Record<string, unknown>;
  onOpen: (nodeId: string, messageId: string | undefined, seq: number, picked?: string) => void;
  onClose: () => void;
}

/** 整屏回放一个区域是怎么长成现在这样的。只看不改，也不调用模型。 */
export function Replay({ regionId, regionName, target, picked, present, onOpen, onClose }: ReplayProps) {
  const { props, leaving } = useModalLayer(onClose);
  const { data: steps, error, retry } = useRead([regionId],
    signal => getTimeline(regionId, signal), '演化记录读取失败', leaving);
  const frames = useMemo(() => steps && buildFrames(steps), [steps]);

  return (
    <dialog
      {...props}
      className={`replay ${leaving ? 'leaving' : ''}`}
      aria-label="演化回放"
    >
      {frames?.length ? <Player regionId={regionId} frames={frames} target={target} picked={picked} present={present} onOpen={onOpen} onClose={onClose} /> : (
        <>
          <ReplayHeader title={regionName} onClose={onClose} />
          <div className={`center-state ${error ? 'error-text' : ''}`} role={error ? 'alert' : 'status'}>
            {error || (frames ? '还没有可以回放的内容。' : <Thinking label="正在读取演化记录…" />)}
            {error && <button className="text-button" onClick={retry}>重试</button>}
          </div>
        </>
      )}
    </dialog>
  );
}

function ReplayHeader({ title, note = '', onClose, children }: { title: string; note?: string; onClose: () => void; children?: ReactNode }) {
  return (
    <header className="replay-header">
      <h2>{title}</h2>
      <span className="muted">{note}</span>
      {children}
      <button className="button secondary" onClick={onClose}>退出回放</button>
    </header>
  );
}

function Player({ regionId, frames, target, picked: initialPick, present, onOpen, onClose }: Omit<ReplayProps, 'regionName'> & { frames: Frame[] }) {
  const start = useMemo(() => target ? frames.findIndex(f => f.step.seq === target) : undefined, [frames, target]);
  const player = usePlayer(frames.length, start);
  const [sharing, share] = useState(false);
  const [showMap, mapAt] = useState<number>();
  const { index, seek, glide } = player;
  const [picked, setPicked] = useState<{ nodeId: string; index: number } | null>(() =>
    initialPick && start === index && frames[index].nodes[initialPick] ? { nodeId: initialPick, index } : null);
  const frame = frames[index];
  const activity = useActivity(regionId, frame.step);
  const archived = activity?.entry?.figure;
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
    onOpen(nodeId, messageId, frame.step.seq, pickedId ?? undefined);
  });
  const period = useMemo(() => {
    const first = dayLabel(frames[0].step.at);
    const latest = dayLabel(frames[frames.length - 1].step.at);
    return first === latest ? '' : `${first} 到 ${latest}`;
  }, [frames]);
  const changed = ['move', 'tidy', 'reparent', 'placement'].includes(frame.step.kind);
  const standing = pickedId ?? frame.focusId;
  useLayoutEffect(() => {
    if (standing) visit('replay', { place:'replay:'+standing, quick:true });
  }, [standing]);
  useEffect(() => () => leave('replay'), []);

  return (
    <>
      <ReplayHeader title={frame.regionName} note={period} onClose={onClose}>
        <ReplayFinder frames={frames} seek={seek} index={index} />
        {archived && <button className="text-button" onClick={() => {
          seek(index);
          mapAt(showMap === index ? undefined : index);
        }}>{showMap === index ? '看现场' : '看星图'}</button>}
        <button className="text-button" onClick={() => { seek(index); share(true); }}>导出跟学</button>
      </ReplayHeader>
      {sharing && <ShareJourney frames={frames} index={index} regionId={regionId} onClose={() => share(false)} />}
      {start === -1 && <div className="muted">原步骤已不可用，已回到历程起点。</div>}
      <div
        className="replay-body"
        style={{ '--glide': `${glide}ms` } as CSSProperties}
        onKeyDown={(event) => {
          if (event.defaultPrevented || (event.target instanceof Element &&
              event.target.closest('input,textarea,select,canvas,.archive-board,[contenteditable=true]'))) return;
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          seek(index + (event.key === 'ArrowLeft' ? -1 : 1));
        }}
      >
        <StepList frames={frames} index={index} onSeek={seek} />
        {archived && showMap !== index && !pickedId ?
          <ArchiveBoard key={frame.step.seq} figure={archived} pause={() => seek(index)} /> :
          <div className="replay-map" onPointerDownCapture={() => seek(index)} onFocusCapture={() => seek(index)}>
            <PerchScope.Provider value="replay:"><ExploreMap
              scene={drawing || changed ? 'layout-' + frame.step.seq : 'history'}
              cast="replay"
              finalRegion={!drawing && index === frames.length-1 ? regionId : undefined}
              transferring={false}
              nodes={drawing?.nodes ?? frame.nodes}
              positions={drawing?.positions ?? frame.positions}
              wires={drawing?.wires}
              activeNodeId={pickedId ?? frame.focusId}
              glide={glide}
              onSelect={id => { if (frame.nodes[id]) pick(id); }}
            /></PerchScope.Provider>
          </div>}
        <StepDetail
          key={regionId}
          playing={player.playing}
          activity={activity}
          onSeek={seek}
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
