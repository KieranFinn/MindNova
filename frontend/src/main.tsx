import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './shared/ErrorBoundary';
import { markShell } from './shared/shell';
import { watchMotion } from './shared/motion';
import { applyTheme, readAppearance } from './shared/theme';
import { restoreFont } from './shared/typeface';
import { applySizes } from './shared/textSizes';
import './styles/tokens.css';
import './styles/base.css';
import './styles/shell.css';
import './styles/capsule.css';
import './styles/conversation.css';
import './styles/interactive.css';
import './styles/lessonTranscript.css';
import './styles/figureHost.css';
import './styles/markdown.css';
import './styles/tools.css';
import './styles/graph.css';
import './styles/views.css';
import './styles/relations.css';
import './styles/merge.css';
import './styles/replay.css';
import './styles/dialog.css';
import './styles/profiles.css';
import './styles/motion.css';
import './styles/interactionDock.css';
import './styles/space.css';
import './styles/splitters.css';
import './styles/textSizes.css';
import './styles/android.css';
import './styles/androidChat.css';
import './styles/androidPanels.css';
import './styles/androidGraph.css';
import './styles/androidReading.css';
import './styles/androidSettings.css';
import './styles/androidStudy.css';

// 画第一帧之前就换好主题，不会先闪一下白
markShell();
watchMotion(document);
applyTheme(readAppearance(), false);
restoreFont(document);
applySizes(document);

const crashed = (
  <main className="crash" role="alert">
    <h1>界面出错了</h1>
    <p>对话都存在本机数据库里，没有丢。重新加载一般就能恢复。</p>
    <button className="button primary" onClick={() => window.location.reload()}>重新加载</button>
  </main>
);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary fallback={crashed}>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
