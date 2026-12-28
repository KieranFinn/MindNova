import { useMemo } from 'react';
import { KnowledgeCards, Report } from '../features/panels';
import { ReportOffer } from '../features/analysis/ReportOffer';
import { hasArchive, useOpportunity, useQuietOffer } from '../features/analysis/useReports';
import { GraphCanvas } from '../features/graph/GraphCanvas';
import { Hint } from '../shared/Hint';
import { ToolsPanel } from './ToolsPanel';
import type { AppModel } from './useApp';
import { useEvent } from '../shared/useEvent';

/** 右栏：图谱、知识、报告，同一时间只看一样。 */
export function RightSide({ app }: { app: AppModel }) {
  const { activeNode, activeNodeId, activeRegion, capsule, capsuleFlow, drag, knowledgeSource, nodes, reporting, workspace } = app;
  const revision = useMemo(() => [activeRegion?.lastActiveAt, app.settings?.version, ...Object.values(nodes).map(
    (node) => [node.id, node.rounds, node.parentId, node.adoptionVersion, node.title, node.knowledgeCount, node.virtual].join('/'),
  )].join('|'), [nodes, activeRegion?.lastActiveAt, app.settings?.version]);
  useOpportunity(reporting, workspace.nodesLoading ? undefined : activeRegion?.id, revision);
  const status = activeRegion && reporting.reports[activeRegion.id];
  const archive = !capsule && hasArchive(status);
  const panel = app.panel === 'report' && !archive ? 'graph' : app.panel;
  const offer = useQuietOffer(capsule || status?.generating ? null : status?.opportunity,
    Boolean(activeNodeId && app.generating.has(activeNodeId)));
  const partner = useEvent(() => { if (activeNode) app.merging.setPartnerFor(activeNode); });
  const openReplay = useEvent(() => app.setReplaying(true));
  return (
    <ToolsPanel dock={app.dock} archive={archive} drawer={app.drawer} panel={panel} onSelect={app.showPanel} onClose={() => app.setDrawer(null)}>
      {!activeRegion && (
        <div className="empty-panel">还没有打开的区域。<Hint id="graph.empty" inline>打开以后，这里会显示图谱和知识卡。</Hint></div>
      )}
      {activeRegion && offer && panel !== 'knowledge' && (
        <ReportOffer key={offer.token} item={offer}
          onDismiss={() => reporting.dismiss(activeRegion.id, offer.key)}
          onGenerate={(target) => {
            void reporting.generateReport(activeRegion.id, target, offer);
            app.showPanel('report');
          }}
        />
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
          actions={app.actions}
          drag={drag}
          locate={capsuleFlow.locate}
          relations={app.relations}
          onFindRelations={app.findRelations}
          onCloseRelations={app.closeRelations}
          onVisit={app.visit}
          meet={app.merging.rules}
          onPartner={partner}
          onRootAction={app.setRootAction}
          onReplay={openReplay}
          full={app.graphFull}
          onFull={app.setGraphFull}
          onSelect={app.selectPath}
          onTidy={workspace.tidy}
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
          key={activeRegion.id}
          region={activeRegion}
          state={reporting.reports[activeRegion.id]}
          onLoad={reporting.loadReport}
          onCancel={reporting.cancelReport}
          onNavigate={app.visit}
          onDraft={app.addToDraft}
          onClose={app.closeReport}
        />
      )}
    </ToolsPanel>
  );
}
