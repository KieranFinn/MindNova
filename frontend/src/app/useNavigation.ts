import { useEffect, useRef, useState, type RefObject } from 'react';
import type { Highlight } from '../features/conversation/MessageList';
import { capturePosition, type ReadingPosition } from '../features/conversation/useReadingPosition';
import type { SearchTarget } from '../features/conversation/searchTarget';
import { useAppStore } from '../shared/store';
import type { Drawer, EvidenceSpan, Message, PanelSelection } from '../shared/types';
import { useEvent } from '../shared/useEvent';

interface Navigation {
  shell: RefObject<HTMLElement>;
  drawer: Drawer;
  setDrawer: (drawer: Drawer) => void;
  graphFull: boolean;
  setGraphFull: (full: boolean) => void;
  arrived: (nodeId: string, regionId?: string, messages?: Message[]) => void;
}
interface ReplayPoint { seq?: number; picked?: string }
interface Origin {
  regionId: string;
  nodeId: string;
  reading?: ReadingPosition;
  panel: PanelSelection;
  drawer: Drawer;
  full: boolean;
  replay?: ReplayPoint;
}

/** 普通选节点结束查证。连续查看多条引用只记第一次出发的位置，不改变区域历史。 */
export function useNavigation({ shell, drawer, setDrawer, graphFull, setGraphFull, arrived }: Navigation) {
  const { activeNodeId, activeRegionId, panel, selectNode, selectCapsule, selectPanel } = useAppStore();
  const [highlight, setHighlight] = useState<Highlight | null>(null);
  const [reading, setReading] = useState<ReadingPosition>();
  const [replay, setReplay] = useState<ReplayPoint>();
  const [trip, setTrip] = useState<{ from: Origin; to: string }>();
  const origin = trip && trip.to === activeNodeId && trip.from.regionId === activeRegionId ? trip.from : undefined;
  const start = useRef<string | null>(null);

  useEffect(() => {
    if (trip && !origin) setTrip(undefined);
  }, [trip, origin]);

  const dismiss = useEvent(() => setTrip(undefined));
  const stay = useEvent(() => {
    start.current = null;
    dismiss();
  });
  const openReplay = useEvent((seq?: number) => {
    dismiss();
    setReplay({ seq });
  });
  const closeReplay = useEvent(() => setReplay(undefined));

  const go = useEvent((nodeId: string, messageId?: string, quote?: string, span?: EvidenceSpan) => {
    selectNode(nodeId);
    setReading(undefined);
    setHighlight(messageId ? { messageId, quote, span, at: Date.now() } : null);
    arrived(nodeId, useAppStore.getState().activeRegionId ?? undefined);
  });
  const visit = useEvent((nodeId: string, messageId?: string, quote?: string, span?: EvidenceSpan, step?: ReplayPoint) => {
    if (activeRegionId && activeNodeId) {
      const from = origin ?? {
        regionId: activeRegionId, nodeId: activeNodeId, reading: capturePosition(shell.current),
        panel, drawer, full: graphFull, replay: step,
      };
      setTrip({ from, to: nodeId });
    }
    setGraphFull(false);
    go(nodeId, messageId, quote, span);
  });
  const fromReplay = useEvent((nodeId: string, messageId: string | undefined, seq: number, picked?: string) => {
    closeReplay();
    visit(nodeId, messageId, undefined, undefined, { seq, picked });
  });
  const openNode = useEvent((nodeId: string, messageId?: string, quote?: string, span?: EvidenceSpan) => {
    start.current = null;
    if (messageId) return visit(nodeId, messageId, quote, span);
    dismiss();
    go(nodeId);
  });
  const openCapsule = useEvent((capsuleId: string, messageId?: string, quote?: string, span?: EvidenceSpan) => {
    start.current = null;
    dismiss();
    selectCapsule(capsuleId);
    setReading(undefined);
    setHighlight(messageId ? { messageId, quote, span, at: Date.now() } : null);
    arrived(capsuleId, 'capsules');
  });
  const locate = useEvent(({node,region,messageId,quote,span,messages}:SearchTarget) => {
    start.current = null;
    dismiss();
    setReading(undefined);
    (region ? selectNode : selectCapsule)(node.id);
    setHighlight({messageId,quote,span,at:Date.now()});
    arrived(node.id,node.regionId,messages);
  });

  const returnTo = useEvent((destination: 'dialogue' | 'capsule' | 'draft') => {
    if (!origin) return;
    if (destination === 'capsule') openCapsule(origin.nodeId);
    else openNode(origin.nodeId);
    setReading(origin.reading);
    if (destination === 'draft') return;
    if (origin.full || origin.drawer) {
      selectPanel(origin.panel);
      setDrawer(origin.drawer);
      setGraphFull(origin.full);
    }
    if (origin.replay) setReplay(origin.replay);
  });
  // 关闭报告或比较清单仍回到打开工具时的节点，不重新展开刚刚关闭的工具。
  const setOut = useEvent(() => {
    start.current = activeNodeId;
    dismiss();
  });
  const comeBack = useEvent((exists: (nodeId: string) => boolean) => {
    const back = start.current ?? origin?.nodeId;
    start.current = null;
    if (!back || !exists(back) || (back === activeNodeId && !origin)) return;
    openNode(back);
    if (origin?.nodeId === back) setReading(origin.reading);
  });
  return { highlight, reading, openNode, openCapsule, locate, visit, setOut, comeBack, origin, returnTo, stay,
    replay, openReplay, closeReplay, fromReplay };
}
