import { KnowledgeCards } from '../features/analysis/KnowledgeCards';
import { Report } from '../features/analysis/Report';
import { GraphCanvas } from '../features/graph/GraphCanvas';
import { Hint } from '../shared/Hint';
import { ToolsPanel } from './ToolsPanel';
import type { AppModel } from './useApp';
import { useEvent } from '../shared/useEvent';

/** 右栏：图谱、知识、报告，同一时间只看一样。 */
export function RightSide({ app }: { app: AppModel }) {
  const { activeNode, activeNodeId, activeRegion, capsule, capsuleFlow, drag, knowledgeSource, nodes, panel, reporting, workspace } = app;
  const openReplay = useEvent(() => app.setReplaying(true));
  return (
    <ToolsPanel dock={app.dock} open={app.drawer === 'right'} panel={panel} onSelect={app.showPanel} onClose={() => app.setDrawer(null)}>
      {!activeRegion && (
        <div className="empty-panel">还没有打开的区域。<Hint id="graph.empty" inline>打开以后，这里会显示图谱、知识和报告。</Hint></div>
      )}
      {panel === 'graph' && activeRegion && (
        <GraphCanvas
          regionId={activeRegion.id}
          nodes={nodes}
          positions={workspace.positions}
          activeNodeId={activeNodeId}
          generating={app.generating}
          landedId={capsuleFlow.landedId}
          unfolding={workspace.unfoldingId === activeRegion.id}
          drop={drag.held?.phase === 'held' ? { enter: drag.enter, leave: drag.leave, over: drag.held.over?.kind === 'graph' } : null}
          locate={capsuleFlow.locate}
          relations={app.relations}
          onFindRelations={app.findRelations}
          onCloseRelations={app.closeRelations}
          onVisit={app.visit}
          meet={app.merging.rules}
          onPartner={() => { if (activeNode) app.merging.setPartnerFor(activeNode); }}
          onRootAction={app.setRootAction}
          onReplay={openReplay}
          onSelect={app.selectPath}
          onMove={workspace.savePosition}
          onTidy={workspace.tidy}
          onPlace={workspace.place}
        />
      )}
      {panel === 'knowledge' && capsule && (
        <div className="empty-panel">灵感胶囊还没有知识卡。<Hint id="knowledge.capsule" inline>放进区域后，就能从回答里提取。</Hint></div>
      )}
      {panel === 'knowledge' && activeNode && !capsule && (
        <KnowledgeCards
          key={activeNode.id}
          nodeId={activeNode.id}
          nodes={nodes}
          sourceMessageId={knowledgeSource?.nodeId === activeNode.id ? knowledgeSource.id : null}
          onNavigate={app.openNode}
          onChanged={workspace.refresh}
        />
      )}
      {panel === 'report' && activeRegion && (
        <Report
          region={activeRegion}
          rounds={Object.values(nodes).reduce((sum, node) => sum + (node.virtual ? 0 : node.rounds), 0)}
          nodeCount={Object.values(nodes).filter((node) => !node.virtual).length}
          state={reporting.reports[activeRegion.id]}
          onLoad={reporting.loadReport}
          onGenerate={reporting.generateReport}
          onCancel={reporting.cancelReport}
          onNavigate={app.visit}
          onAsk={app.ask}
          onDraft={app.addToDraft}
          onClose={app.closeReport}
        />
      )}
    </ToolsPanel>
  );
}
