import type { AppModel } from './useApp';
import { ChatQuickSettings } from '../features/settings/ChatQuickSettings';

/** 首问、分支和已有对话共用同一份模型版本。切换节点时也不允许抢在设置保存之前发送。 */
export function ChatControls({ app }: { app: AppModel }) {
  const { settings, needsModel, setSettings, setQuickSaving } = app;
  if (!settings || settings.provider !== 'openai' || needsModel) return null;
  return <ChatQuickSettings settings={settings}
    disabled={!!app.starting || app.generating.size > 0}
    onBusy={setQuickSaving}
    saved={next => setSettings(old => (old?.version ?? 0) > (next.version ?? 0)
      ? old : { ...next, localIntent: old?.localIntent ?? next.localIntent })} />;
}
