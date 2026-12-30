import type { MutableRefObject } from 'react';
import { Position } from '@xyflow/react';
import type { SpaceActions } from '../../app/useSpaceActions';
import type { LayoutPosition } from '../../shared/types';
import type { MeetRules } from '../merge/useMeet';
import type { Wire } from '../views/projection';
import type { TopicNode } from './GraphNode';
import { NODE_SIZE, type Point, type Size, type Topic } from './layout';
import type { Overview } from './mapOverview';
import type { Constellation, StarPrefs } from './starLayout';
import type { Frame } from './useStableMap';
import type { Covered } from './viewport';

/** 屏幕上的一点对应图谱里的哪个空位，以及落下后在屏幕上占的那一块。 */
export type Locate = (x: number, y: number) => { place: Point; rect: Point & Size };

export interface GraphViewProps {
  /** 换了场景就重新决定看哪里；同一个场景里，只有当前节点看不见时才挪过去。 */
  scene: string;
  /** 演的是哪一台戏：同一台里的增减有登场和退场，换一台就整个换掉。不写就和 scene 一样。 */
  cast?: string;
  nodes: Record<string, Topic>;
  positions: LayoutPosition[];
  /** 聚焦时 positions 是局部排版，重新整理要看原图是否有手动坐标。 */
  moved?: boolean;
  activeNodeId: string | null;
  followSelection?: boolean;
  generating?: Set<string>;
  /** 本机工作区才可展示已经授权下发的资料计数，回放及跟学默认关闭。 */
  showResearch?: boolean;
  /** 刚从外面落进来的节点。 */
  landedId?: string | null;
  /** 刚建好的区域，画布先展开。 */
  unfolding?: boolean;
  freshPrediction?: boolean;
  slots?: Point[];
  miniMap?: boolean;
  /** 位置变化时滑过去要多久，毫秒。 */
  glide?: number;
  onSelect: (nodeId: string, click?: React.MouseEvent) => void;
  onMenu?: (id: string, at: Point, click?: React.MouseEvent) => void;
  /** 哪一边被清单盖住了。盖着的时候只在露出来的地方看，拿掉以后回到原来的视角。 */
  covered?: Covered | null;
  /** 不给就不能拖动。 */
  onMove?: (position: LayoutPosition) => void;
  spaces?: SpaceActions;
  locate?: MutableRefObject<Locate | null>;
  /** 拖到另一个节点上能做什么。不给就只是拖动。 */
  meet?: MeetRules;
  wires?: Wire[];
  onWire?: (key: string) => void;
  viewportKey?: string;
  frame?: Frame;
  layoutSize?: Size;
  localTree?: 'rows' | 'wide';
  cameraId?: string;
  overview?: Overview;
  dock?: HTMLElement | null;
  star?: {map:Constellation; prefs:StarPrefs; tidy:number; full:boolean; manual:boolean; preview?:string; jump?:{id:string}; shortcut?:string; panel?:string; branch?:{key:string; ready:()=>void}};
}

export const panelOf = (box: HTMLElement | null, local?: 'rows' | 'wide') => {
  const full = box?.closest('.graph-full');
  return local ? (full ? 'fullFocus' : 'sideFocus') : (full ? 'full' : 'side');
};
export const NONE = new Set<string>();
/** 小图直接画完。大图保留完整排版、拖动与小地图数据，只挂载视口内的节点和相交的连线。 */
export const VIEWPORT_LIMIT = 320;
// GraphNode 的上下接口各宽高 1px，居中压在卡片边缘。即使端点不在视口，连线也能准确落到它上面。
const HANDLE_X = (NODE_SIZE.width - 1) / 2;
export const HANDLES: TopicNode['handles'] = [
  { type: 'target', position: Position.Top, x: HANDLE_X, y: -0.5, width: 1, height: 1 },
  { type: 'source', position: Position.Bottom, x: HANDLE_X, y: NODE_SIZE.height - 0.5, width: 1, height: 1 },
];
