import { create } from 'zustand';
import { preferences } from './preferences.ts';
import type { PanelSelection } from './types';

const REGION_KEY = 'deep_mind_hybrid_last_region';
const NODE_PREFIX = 'deep_mind_hybrid_node_';

interface AppState {
  activeRegionId: string | null;
  activeNodeId: string | null;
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
  panel: 'graph',
  selectRegion: (activeRegionId) => {
    if (activeRegionId) preferences.setItem(REGION_KEY, activeRegionId);
    else preferences.removeItem(REGION_KEY);
    set({ activeRegionId, activeNodeId: null });
  },
  selectNode: (activeNodeId) => set((state) => {
    if (state.activeRegionId) rememberNode(state.activeRegionId, activeNodeId);
    return { activeNodeId };
  }),
  selectCapsule: (activeNodeId) => set({ activeNodeId }),
  selectPanel: (panel) => set({ panel }),
}));
