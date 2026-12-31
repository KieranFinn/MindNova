import { useNodeChanges } from './useNodeChanges';
import { usePlaces } from './usePlaces';
import { useRegionMap } from './useRegionMap';
import { useRegions } from './useRegions';

/** 打开着的区域：读到了什么，和能对它做的全部改动。改动都是点下去界面马上变，后台同时去存；没存成就退回原样，并说明原因。 */
export function useWorkspace(openNode: (nodeId: string, messageId?:string, quote?:string) => void,
  restoreNode: (nodeId: string, regionId: string) => void, onError: (message: string) => void,
  restoreCapsule: (id: string) => boolean) {
  const map = useRegionMap(openNode, restoreNode, onError);
  const { regions, nodes, positions, regionsLoading, nodesLoading, regionError, nodeError, load, refresh, openRegion } = map;
  return {
    regions, nodes, positions, regionsLoading, nodesLoading, regionError, nodeError, load, refresh, openRegion, showResult:map.showResult,
    noteRounds: map.noteRounds, noteAdoption: map.noteAdoption,
    ...useRegions(map), ...useNodeChanges(map, restoreCapsule), ...usePlaces(map),
  };
}

export type Workspace = ReturnType<typeof useWorkspace>;
