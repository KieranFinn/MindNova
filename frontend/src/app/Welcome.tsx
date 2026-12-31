import { ChatControls } from './ChatControls';
import { Companion } from '../features/companion/Companion';
import { useStore } from 'zustand';
import { Hint } from '../shared/Hint';
import { isSubmitKey } from '../shared/keyboard';
import { PaneButton, type Panes } from '../shared/PaneButton';
import { Thinking } from '../shared/Thinking';
import { ModelPending } from '../features/settings/ModelPending';
import { FirstConnection } from '../features/panels';
import { onPhone, realModelOnly } from '../shared/shell';
import { Logo } from './Logo';
import { localAddress } from '../shared/profileTemplate';
import type { AppModel } from './useApp';

interface WelcomeProps {
  loading: boolean;
  error: string;
  app: AppModel;
  panes: Panes;
  onRetry: () => void;
}

const FIRST = 'first-question';

/** 首问和普通草稿一样只在本机保存。建区成功后才交给正常的消息流。 */
export function Welcome({ loading, error, app, panes, onRetry }: WelcomeProps) {
  const { composer, settings, startStudy } = app;
  const prediction = realModelOnly ? app.intentEngine.disclosure : undefined;
  const local = realModelOnly && settings && localAddress(settings.baseUrl);
  const draft = useStore(composer.drafts, texts => texts[FIRST] ?? '');
  const send = () => {
    if (!draft.trim() || !settings || app.quickSaving) return;
    const pending = startStudy(draft.trim());
    void pending?.then(saved => {
      if (saved && composer.getDraft(FIRST) === draft) composer.setDraft(FIRST, '');
    });
  };
  if (onPhone && loading && !app.regions.length && !error) {
    return <main className="welcome-panel phone-opening">
      <div className="phone-brand"><Logo />MindNova</div>
      <Thinking label="正在打开…" />
    </main>;
  }
  return <main className="welcome-panel">
    <header className="conversation-header">
      {!app.firstUse && <PaneButton side="left" panes={panes} />}
      {onPhone ? <div className="phone-brand"><Companion active={panes.drawer!=='left'}/>MindNova</div> : <Companion/>}
      {!app.firstUse && <PaneButton side="right" panes={panes} />}
    </header>
    {loading ? <Thinking late label="正在打开…" /> : error ? (
      <div className="center-state error-text" role="alert">
        {error}<button className="button secondary" onClick={onRetry}>重新读取</button>
      </div>
    ) : realModelOnly && !settings ? (
      <div className="welcome-content"><ModelPending retry={app.retrySettings} /></div>
    ) : settings && app.needsModel ? (
      <section className="welcome-content first-connection" aria-labelledby="connect-title">
        <h1 id="connect-title">连接模型</h1>
        {onPhone && <p className="panel-description setup-note">还没有可用的对话模型。保存连接后就可以提问。</p>}
        {settings.locked ? <p className="warning-banner" role="alert">
          {settings.problem ?? '模型由启动环境指定。请检查模型与密钥设置，或取消 LLM_PROVIDER 后重新打开。'}
        </p> : <FirstConnection settings={settings} onSaved={app.setSettings} first />}
        {onPhone && <button className="text-button backup-entry" type="button" onClick={() => app.setSettingsOpen('storage')}>从备份恢复</button>}
      </section>
    ) : (
      <form className="welcome-content" onSubmit={event => { event.preventDefault(); send(); }}>
        <h1><label htmlFor="first-question">想弄明白什么？</label></h1>
        <div className="first-composer">
          <div className="draft-entry">
            <textarea id="first-question" rows={3} autoFocus={!onPhone} enterKeyHint={onPhone ? 'enter' : undefined} value={draft}
              placeholder="写下你的第一个问题…" onChange={e => composer.setDraft(FIRST, e.target.value)}
              onKeyDown={e => {
                if (onPhone || !isSubmitKey(e.nativeEvent)) return;
                e.preventDefault();
                if (!e.repeat) send();
              }} />
            <ChatControls app={app} />
          </div>
          <button className="button primary" type="submit" disabled={!settings || app.quickSaving || !draft.trim()}>提问</button>
        </div>
        {!settings ? <ModelPending retry={app.retrySettings} /> : <div className="first-info">
          <Hint id="welcome.about" inline>{onPhone ? '提问后创建研究区域' : '回车提问，自动创建研究区域。'}</Hint>
          <button className="text-button" type="button" onClick={() => app.setSettingsOpen(realModelOnly ? 'model' : true)}>
            {app.offline ? '离线演示 · 占位回答' : settings.model + (onPhone ? '' : local ? ' · 本机服务' : realModelOnly ? '' : ' · 可能收费')}
          </button>
          {!onPhone && prediction && !prediction.local && <button type="button" className="text-button"
            title={prediction.note} onClick={() => app.setSettingsOpen('intent')}>· 回答后最多预测一次</button>}
          {!onPhone && realModelOnly && (!local || (prediction && !prediction.local)) && <span>· 可能收费</span>}
        </div>}
      </form>
    )}
  </main>;
}
