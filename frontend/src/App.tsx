import { DockContext } from './features/interactive/Dock';
import { InteractionDivider } from './app/InteractionDivider';
import { Dialogs } from './app/Dialogs';
import { LeftSide } from './app/LeftSide';
import { RightSide } from './app/RightSide';
import { Talk } from './app/Talk';
import { useApp } from './app/useApp';
import { AnalysisSettings } from './features/analysis/AnalysisAccess';
import { CapsuleGhost } from './features/capsule/CapsuleGhost';

/** 只负责把各块摆好：数据和动作在 app/useApp.ts，画面在 features 里。 */
export default function App() {
  const app = useApp();
  return (
    <div ref={app.shell} className={`app-shell ${app.drag.held || app.actions.drag.held ? 'dragging' : ''}`}
      data-dock={app.dock.item ? (app.dock.selected ? 'shown' : 'parked') : undefined} data-drawer={app.drawer ?? undefined}>
      <LeftSide app={app} />
      <AnalysisSettings.Provider value={app.settings}>
        <DockContext.Provider value={app.dock}><Talk app={app} /></DockContext.Provider>
        <RightSide app={app} />
      </AnalysisSettings.Provider>
      {app.relations.search && !app.drawer && (
        <button className="button primary back-to-relations" onClick={() => app.showPanel('graph')}>回到比较</button>
      )}
      {app.dock.item && !app.dock.narrow && <InteractionDivider />}
      <Dialogs app={app} />
      <CapsuleGhost held={app.drag.held} ghost={app.drag.ghost} />
    </div>
  );
}
