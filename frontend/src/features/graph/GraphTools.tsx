import { createPortal } from 'react-dom';
import { ControlButton, Controls, MiniMap, getNodesBounds, getViewportForBounds, useStore, useStoreApi } from '@xyflow/react';
import type { Camera } from './useCamera';
import { NODE_SIZE, type Point, type Size } from './layout';
import { type Overview, overviewCamera } from './mapOverview';
import { isInView, zoomViewport, type Viewport } from './viewport';

interface Props {
  open: Size;
  home?: Viewport;
  overview?: Overview;
  focus?: Point;
  dock?: HTMLElement | null;
  scrolls: boolean;
  mini: boolean;
  remember: (camera?: Viewport) => void;
  camera: Camera;
}

/** 在边缘点选后再放大，也要让刚才的卡片留在视野内。 */
export function GraphTools({open, home, overview, focus, dock, scrolls, mini, remember, camera}: Props) {
  const store = useStoreApi();
  const atMin = useStore(s => s.transform[2] <= s.minZoom);
  const atMax = useStore(s => s.transform[2] >= s.maxZoom);
  const corner = useStore(({ transform: [x, y, z], width, height }) => {
    if (!mini) return;
    if (overview && x + z * overview.left >= -1 && y + z * overview.top >= -1
      && x + z * (overview.left + overview.width) <= width + 1
      && y + z * (overview.top + overview.height) <= height + 1) return;
    return overview && focus && (focus.x + NODE_SIZE.width) * z + x > open.width - 174
      && (focus.y + NODE_SIZE.height) * z + y > open.height - 116 ? 'top-left' : 'bottom-right';
  });
  const move = (view: Viewport, reset = false) => {
    remember(reset ? undefined : view);
    camera.move(view);
  };
  const zoom = (factor: number) => {
    const current = camera.current();
    const { minZoom, maxZoom } = store.getState();
    const next = Math.max(minZoom, Math.min(maxZoom, current.zoom * factor));
    const anchor = focus && isInView(focus, current, open) ? focus : undefined;
    move(overview && anchor ? overviewCamera(overview, anchor, open, next) : zoomViewport(current, next, open, anchor));
  };
  const fit = () => {
    if (home) return move(home, true);
    const { nodes, minZoom, maxZoom } = store.getState();
    const visible = nodes.filter(item => !item.className?.includes('leaving'));
    if (visible.length && open.width && open.height) {
      move(getViewportForBounds(getNodesBounds(visible), open.width, open.height, minZoom, maxZoom, .1), true);
    }
  };
  const factor = overview ? 1.25 : 1.2;
  const controls = [
    { key: 'zoomin', label: '放大', disabled: atMax, click: () => zoom(factor), path: 'M9 1H11V9H19V11H11V19H9V11H1V9H9Z' },
    { key: 'zoomout', label: '缩小', disabled: atMin, click: () => zoom(1 / factor), path: 'M1 9H19V11H1Z' },
    { key: 'fitview', label: '适应画布', click: fit, path: 'M1 7V1H7V3H3V7ZM13 1H19V7H17V3H13ZM1 13H3V17H7V19H1ZM17 13H19V19H13V17H17Z' },
  ];
  const tools = (
    <Controls aria-label="图谱缩放" showInteractive={false} orientation="horizontal" showFitView={false} showZoom={false}>
      {controls.map(({ key, label, disabled, click, path }) => (
        <ControlButton key={key} className={'react-flow__controls-' + key} title={label} aria-label={label} disabled={disabled} onClick={click}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d={path} /></svg>
        </ControlButton>
      ))}
    </Controls>
  );
  return <>
    {dock ? createPortal(<>{scrolls && <span>上下滚动</span>}{tools}</>, dock) : tools}
    {corner && <MiniMap position={corner} pannable zoomable />}
  </>;
}
