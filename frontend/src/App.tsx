import { CompanionWatch } from './features/companion/Watch';
import { canFloat, CompanionWindow } from './features/companion/window';
import { DockContext } from './features/interactive/Dock';
import { InteractionDivider } from './app/InteractionDivider';
import { SideLights } from './features/intent/SideLights';
import { Dialogs } from './app/Dialogs';
import { LeftSide } from './app/LeftSide';
import { RightSide } from './app/RightSide';
import { Talk } from './app/Talk';
import { useApp } from './app/useApp';
import { AnalysisSettings } from './features/analysis/AnalysisAccess';
import { CapsuleGhost } from './features/capsule/CapsuleGhost';
import { AndroidPicker } from './shared/AndroidPicker';
import { onPhone } from './shared/shell';

/** 只负责把各块摆好：数据和动作在 app/useApp.ts，画面在 features 里。 */
export default function App() {
  const app = useApp();
  return (
    <div ref={app.shell} className={`app-shell ${app.drag.held || app.actions.drag.held ? 'dragging' : ''}`}
      data-first={app.firstUse || undefined}
      data-fold-left={app.sides.folded.left || undefined}
      data-fold-right={app.sides.folded.right || undefined}
      data-dock={app.dock.item ? (app.dock.selected ? 'shown' : 'parked') : undefined} data-drawer={app.drawer ?? undefined}>
      {!app.firstUse && <LeftSide app={app} />}
      <AnalysisSettings.Provider value={app.settings}>
        <DockContext.Provider value={app.dock}><Talk app={app} /></DockContext.Provider>
        {!app.firstUse && <RightSide app={app} />}
      </AnalysisSettings.Provider>
      {!app.firstUse && <InteractionDivider {...app.sides} dock={!!app.dock.item} />}
      {!app.firstUse && <SideLights app={app} />}
      <CompanionWatch app={app} />
      {canFloat && <CompanionWindow />}
      <Dialogs app={app} />
      {onPhone && <AndroidPicker shell={app.shell} />}
      <CapsuleGhost held={app.drag.held} ghost={app.drag.ghost} />
    </div>
  );
}
