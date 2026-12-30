import { create } from 'zustand';
import { preferences } from './preferences.ts';
import type { PanelSelection } from './types';

const REGION_KEY = 'deep_mind_hybrid_last_region';
const NODE_PREFIX = 'deep_mind_hybrid_node_';

interface AppState {
  activeRegionId: string | null;
  activeNodeId: string | null;
  /** 主动再次定位当前节点。消息、布局和面板刷新不改变这个计数。 */
  nodeReselection: number;
  panel: PanelSelection;
  selectRegion: (regionId: string | null) => void;
  selectNode: (nodeId: string | null) => void;
  /** 打开灵感胶囊：它不属于这个区域，不记成区域里上次停留的地方。 */
  selectCapsule: (capsuleId: string) => void;
  selectPanel: (panel: PanelSelection) => void;
}

export function rememberedNode(regionId: string): string | null {
  return preferences.getItem(`${NODE_PREFIX}${regionId}`);
}

export function rememberNode(regionId: string, id: string | null) {
  if (id) preferences.setItem(`${NODE_PREFIX}${regionId}`, id);
  else preferences.removeItem(`${NODE_PREFIX}${regionId}`);
}

export function forgetRegion(regionId: string): void {
  preferences.removeItem(`${NODE_PREFIX}${regionId}`);
}

export const useAppStore = create<AppState>((set) => ({
  activeRegionId: preferences.getItem(REGION_KEY),
  activeNodeId: null,
  nodeReselection: 0,
  panel: 'graph',
  selectRegion: (activeRegionId) => {
    if (activeRegionId) preferences.setItem(REGION_KEY, activeRegionId);
    else preferences.removeItem(REGION_KEY);
    set({ activeRegionId, activeNodeId: null });
  },
  selectNode: (activeNodeId) => set((state) => {
    if (state.activeRegionId) rememberNode(state.activeRegionId, activeNodeId);
    if (activeNodeId && activeNodeId === state.activeNodeId) return { nodeReselection: state.nodeReselection + 1 };
    return { activeNodeId };
  }),
  selectCapsule: (activeNodeId) => set({ activeNodeId }),
  selectPanel: (panel) => set({ panel }),
}));
