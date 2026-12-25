import { useEffect, useState, type ReactNode } from 'react';
import { errorText, getStorage, saveModelSettings, testModelSettings } from '../../shared/api';
import { CopyButton } from '../../shared/CopyButton';
import { Hint } from '../../shared/Hint';
import { useHints, type HintMode } from '../../shared/hints';
import { Modal } from '../../shared/Modal';
import { noMenuBar, onPhone, tellShell } from '../../shared/shell';
import { THEMES, applyTheme, readTheme } from '../../shared/theme';
import type { ModelSettings, ModelSettingsInput } from '../../shared/types';
import { PRESETS } from './presets';

interface SettingsDialogProps {
  settings: ModelSettings | null;
  onSaved: (settings: ModelSettings) => void;
  onClose: () => void;
  children?: ReactNode;
}

export function SettingsDialog({ settings, onSaved, onClose, children }: SettingsDialogProps) {
  return (
    <Modal title="设置" onClose={onClose}>
      <ThemePicker />
      <HintPicker />
      {settings
        ? <ModelForm settings={settings} onSaved={onSaved} />
        : <p className="error-text">读不到模型设置，请重新打开应用。</p>}
      <StorageNote />
      {children}
    </Modal>
  );
}

/** 让人知道自己的对话在哪个文件里，想备份或换电脑时找得到。 */
function StorageNote() {
  const [database, setDatabase] = useState('');
  useEffect(() => {
    getStorage().then((storage) => setDatabase(storage.database)).catch(() => undefined);
  }, []);
  if (!database) return null;
  return (
    <section className="storage-note">
      <h3>数据</h3>
      <p className="panel-description">{onPhone
        ? '对话只存在这台手机的应用里。卸载应用会一起删掉，卸载或换手机之前先备份。'
        : <>对话只存在这台电脑的这个文件里，删掉应用也不会丢。{!noMenuBar && <Hint id="settings.backup" inline>想留底，用菜单「文件」里的「备份对话」。</Hint>}</>}</p>
      {noMenuBar && (
        <div className="preset-row">
          <button type="button" className="button secondary" onClick={() => tellShell({ kind: 'backup' })}>备份对话…</button>
          <button type="button" className="button secondary" onClick={() => tellShell({ kind: 'restore' })}>从备份恢复…</button>
        </div>
      )}
      {!onPhone && <p className="storage-path"><code>{database}</code><CopyButton text={() => database} label="复制路径" /></p>}
    </section>
  );
}

function ThemePicker() {
  const [theme, setTheme] = useState(readTheme);
  return (
    <fieldset className="choice-group">
      <legend>外观</legend>
      {THEMES.map((item) => (
        <label key={item.id} className="choice">
          <input
            type="radio"
            name="theme"
            checked={theme === item.id}
            onChange={() => {
              applyTheme(item.id);
              setTheme(item.id);
            }}
          />
          <span className="theme-swatch" data-theme={item.id} />
          {item.label}
        </label>
      ))}
    </fieldset>
  );
}

const HINT_MODES: Array<{ id: HintMode; label: string }> = [
  { id: 'never', label: '永不' }, { id: 'first', label: '仅初次显示' }, { id: 'always', label: '一直' },
];

function HintPicker() {
  const { mode, seen, setMode, forget } = useHints();
  return (
    <fieldset className="choice-group">
      <legend>说明文字</legend>
      {HINT_MODES.map((item) => (
        <label key={item.id} className="choice">
          <input type="radio" name="hints" checked={mode === item.id} onChange={() => setMode(item.id)} />
          {item.label}
        </label>
      ))}
      <button type="button" className="text-button branch-button" disabled={mode !== 'first' || !Object.keys(seen).length} onClick={forget}>
        重新显示初次说明
      </button>
    </fieldset>
  );
}

/** 密钥按“协议 + 主机”认主人，和后端的规则一致。 */
function originOf(url: string): string {
  try {
    return new URL(url.trim()).origin;
  } catch {
    return '';
  }
}

function ModelForm({ settings, onSaved }: { settings: ModelSettings; onSaved: (settings: ModelSettings) => void }) {
  const [provider, setProvider] = useState(settings.provider);
  const [model, setModel] = useState(settings.model);
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl);
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const preset = PRESETS.find((item) => item.baseUrl === baseUrl);
  const keyKnown = settings.keyOrigins.includes(originOf(baseUrl));

  async function run(work: (input: ModelSettingsInput) => Promise<{ ok: boolean; message: string }>) {
    setBusy(true);
    setResult(null);
    try {
      setResult(await work({ provider, model, baseUrl, apiKey: apiKey.trim() || null }));
    } catch (error) {
      setResult({ ok: false, message: errorText(error, '操作失败') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => {
      event.preventDefault();
      void run(async (input) => {
        onSaved(await saveModelSettings(input));
        setApiKey('');
        return { ok: true, message: input.provider === 'fake' ? '已切换到离线演示' : '已保存，下一次提问就会用它' };
      });
    }}>
      <fieldset className="choice-group" disabled={settings.locked}>
        <legend>模型</legend>
        <label className="choice">
          <input type="radio" name="provider" checked={provider === 'fake'} onChange={() => setProvider('fake')} />
          离线演示
        </label>
        <label className="choice">
          <input type="radio" name="provider" checked={provider === 'openai'} onChange={() => setProvider('openai')} />
          接入真正的模型
        </label>
      </fieldset>
      {settings.locked && (
        <p className="warning-banner">模型由启动时的环境变量 LLM_PROVIDER 指定，这里改不了。去掉那个变量再启动，就能在这里设置。</p>
      )}
      {provider === 'fake' ? (
        <p className="panel-description">不联网、不收费，回答是固定的占位内容。<Hint id="settings.offline" inline>适合先熟悉怎么分支、怎么用图谱。</Hint></p>
      ) : (
        <fieldset className="field-group" disabled={settings.locked || busy}>
          <div className="preset-row">
            {PRESETS.filter((item) => !onPhone || item.id !== 'ollama').map((item) => (
              <button
                type="button"
                key={item.id}
                className={`preset ${item.id === preset?.id ? 'active' : ''}`}
                onClick={() => {
                  setBaseUrl(item.baseUrl);
                  setModel(item.model);
                  setResult(null);
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
          {preset && <Hint id="settings.preset" className="panel-description">{preset.hint}</Hint>}
          <label>接口地址<input value={baseUrl} spellCheck={false} onChange={(event) => setBaseUrl(event.target.value)} /></label>
          <label>模型名称<input value={model} spellCheck={false} onChange={(event) => setModel(event.target.value)} /></label>
          <label>
            API 密钥
            <input
              type="password"
              autoComplete="off"
              value={apiKey}
              placeholder={keyKnown ? '这个地址已经有密钥，留空就继续用' : preset?.id === 'ollama' ? '本机服务可以不填' : '粘贴这个服务商给你的密钥'}
              onChange={(event) => setApiKey(event.target.value)}
            />
          </label>
          <p className="panel-description">
            密钥只存在{onPhone ? '这台手机的应用里' : '这台电脑你的用户目录里'}，不会再显示出来。
            提问、相关的上文和知识卡会发给上面这个地址，费用由那家服务商收取。
          </p>
        </fieldset>
      )}
      {result && <p role="status" className={result.ok ? 'result-ok' : 'error-text'}>{result.message}</p>}
      <div className="modal-actions">
        {provider === 'openai' && (
          <button type="button" className="button secondary" disabled={busy} aria-busy={busy} onClick={() => void run(testModelSettings)}>
            {busy ? '请稍等…' : '测试连接'}
          </button>
        )}
        <button className="button primary" disabled={busy || settings.locked}>保存模型设置</button>
      </div>
    </form>
  );
}
