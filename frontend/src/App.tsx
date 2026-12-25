import { Dialogs } from './app/Dialogs';
import { LeftSide } from './app/LeftSide';
import { RightSide } from './app/RightSide';
import { Talk } from './app/Talk';
import { useApp } from './app/useApp';
import { CapsuleGhost } from './features/capsule/CapsuleGhost';

/** 只负责把各块摆好：数据和动作在 app/useApp.ts，画面在 features 里。 */
export default function App() {
  const app = useApp();
  return (
    <div className={`app-shell ${app.drag.held ? 'dragging' : ''}`}>
      <LeftSide app={app} />
      <Talk app={app} />
      <RightSide app={app} />
      {app.relations.search && !app.drawer && (
        <button className="button primary back-to-relations" onClick={() => app.showPanel('graph')}>回到比较</button>
      )}
      <Dialogs app={app} />
      <CapsuleGhost held={app.drag.held} ghost={app.drag.ghost} />
    </div>
  );
}
