import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { onPhone, sidebarHidden } from '../shared/shell';
import { LearningRecords, Report } from '../features/panels';
import { ReportOffer } from '../features/analysis/ReportOffer';
import { hasArchive, useOpportunity, useQuietOffer } from '../features/analysis/useReports';
import { GraphCanvas } from '../features/graph/GraphCanvas';
import { Hint } from '../shared/Hint';
import { ToolsPanel } from './ToolsPanel';
import type { AppModel } from './useApp';
import { useEvent } from '../shared/useEvent';

// 手机上首次打开图谱前不计算隐藏的布局。打开过后仍保留原画布、缩放和拖动状态。
function useGraphReady(show: boolean, folded: boolean) {
  const [mounted, mount] = useState(!onPhone);
  useLayoutEffect(() => {
    if (mounted) return;
    const check = () => { if (show || (!folded && !sidebarHidden('right'))) mount(true); };
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, [mounted, show, folded]);
  return mounted || show;
}

export function RightSide({ app }: { app: AppModel }) {
  const { activeNode, activeNodeId, activeRegion, capsule, capsuleFlow, drag, nodes, reporting, workspace } = app;
  const graphReady = useGraphReady(app.drawer === 'right' || app.graphFull || !!app.dock.item || !!drag.held || !!app.actions.drag.held,
    app.sides.folded.right);
  const revision = useMemo(() => [activeRegion?.lastActiveAt, app.settings?.version, ...Object.values(nodes).map(
    (node) => [node.id, node.rounds, node.parentId, node.adoptionVersion, node.title, node.virtual].join('/'),
  )].join('|'), [nodes, activeRegion?.lastActiveAt, app.settings?.version]);
  useOpportunity(reporting, workspace.nodesLoading ? undefined : activeRegion?.id, revision);
  const status = activeRegion && reporting.reports[activeRegion.id];
  const archive = !capsule && hasArchive(status);
  const panel = app.panel === 'report' && !archive ? 'graph' : app.panel;
  const { mapNotice, reveal, pad } = app.intentEngine;
  const [missed, setMissed] = useState<string>();
  // 只为收起时到达的自动建议提供查看入口。已打开的分支直接展示在图谱上。
  const pending = reveal && mapNotice;
  useEffect(() => {
    setMissed(pending && sidebarHidden('right') ? pending : undefined);
  }, [pending]);
  const offer = useQuietOffer(capsule || status?.generating ? null : status?.opportunity,
    Boolean(activeNodeId && app.generating.has(activeNodeId)));
  const partner = useEvent(() => { if (activeNode) app.merging.setPartnerFor(activeNode); });
  const openReplay = useEvent(() => app.setReplaying(true));
  return (
    <ToolsPanel dock={app.dock} archive={archive} drawer={app.drawer} panel={panel} onSelect={app.showPanel} onClose={() => app.setDrawer(null)}>
      {!activeRegion && (
        <div className="empty-panel empty-workspace">
          <span>{panel === 'knowledge' ? '还没有学习记录' : '从一个问题开始'}</span>
          <Hint id="graph.empty" inline>{panel === 'knowledge' ? '练习和图解实验的记录会出现在这里。' : '提问后，图谱会在这里展开。'}</Hint>
        </div>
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
      {panel === 'graph' && activeRegion && missed && missed === mapNotice && reveal &&
        <button className="text-button map-arrival" type="button" onClick={reveal}>查看分支建议</button>}
      {panel === 'graph' && activeRegion && graphReady && (
        <GraphCanvas
          prediction={pad}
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
      {panel === 'knowledge' && activeRegion && capsule && (
        <div className="empty-panel">独立灵感胶囊不记录区域学习进度。</div>
      )}
      {panel === 'knowledge' && activeNode && !capsule && (
        <LearningRecords key={activeNode.id} node={activeNode} onNavigate={app.openNode} />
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
