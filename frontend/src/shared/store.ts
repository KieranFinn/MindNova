import { create } from 'zustand';
import type { PanelSelection } from './types';

const REGION_KEY = 'deep_mind_hybrid_last_region';
const NODE_PREFIX = 'deep_mind_hybrid_node_';

interface AppState {
  activeRegionId: string | null;
  activeNodeId: string | null;
  panel: PanelSelection;
  selectRegion: (regionId: string | null) => void;
  selectNode: (nodeId: string | null) => void;
  selectPanel: (panel: PanelSelection) => void;
}

export function rememberedNode(regionId: string): string | null {
  return localStorage.getItem(`${NODE_PREFIX}${regionId}`);
}

export function forgetRegion(regionId: string): void {
  localStorage.removeItem(`${NODE_PREFIX}${regionId}`);
}

export const useAppStore = create<AppState>((set) => ({
  activeRegionId: localStorage.getItem(REGION_KEY),
  activeNodeId: null,
  panel: 'graph',
  selectRegion: (activeRegionId) => {
    if (activeRegionId) localStorage.setItem(REGION_KEY, activeRegionId);
    else localStorage.removeItem(REGION_KEY);
    set({ activeRegionId, activeNodeId: null });
  },
  selectNode: (activeNodeId) => set((state) => {
    if (state.activeRegionId) {
      if (activeNodeId) localStorage.setItem(`${NODE_PREFIX}${state.activeRegionId}`, activeNodeId);
      else localStorage.removeItem(`${NODE_PREFIX}${state.activeRegionId}`);
    }
    return { activeNodeId };
  }),
  selectPanel: (panel) => set({ panel }),
}));
