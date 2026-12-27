import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, errorText, getModelSettings, getStorage, saveModelSettings, testModelSettings } from '../../shared/api';
import { CopyButton } from '../../shared/CopyButton';
import { Hint } from '../../shared/Hint';
import { useHints, type HintMode } from '../../shared/hints';
import { Modal } from '../../shared/Modal';
import { modelChanged } from '../../shared/modelRevision';
import { originOf, TASKS } from '../../shared/profileTemplate';
import { noMenuBar, onPhone, tellShell } from '../../shared/shell';
import { THEMES, applyTheme, readTheme } from '../../shared/theme';
import type { ModelSettings, ModelSettingsInput, ModelTask } from '../../shared/types';
import { ModelPending } from './ModelPending';
import { ProfileManager } from './ProfileManager';
import { PRESETS } from './presets';

interface SettingsDialogProps {
  retrySettings?: () => void;
  settings: ModelSettings | null;
  onSaved: (settings: ModelSettings) => void;
  onClose: () => void;
  children?: ReactNode;
}

export function SettingsDialog({ settings, retrySettings, onSaved, onClose, children }: SettingsDialogProps) {
  const [profiles, setProfiles] = useState(false);
  if (profiles) return (
    <Modal title="模型模板与任务分配" wide onClose={onClose}>
      <ProfileManager onSaved={onSaved} onBack={() => setProfiles(false)} />
    </Modal>
  );
  return (
    <Modal title="设置" onClose={onClose}>
      <ThemePicker />
      <HintPicker />
      {settings
        ? <ModelForm settings={settings} onSaved={onSaved} onProfiles={() => setProfiles(true)} />
        : <ModelPending retry={retrySettings} />}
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

interface ModelFormProps {
  settings: ModelSettings;
  onSaved: (settings: ModelSettings) => void;
  onProfiles: () => void;
}

function ModelForm({ settings, onSaved, onProfiles }: ModelFormProps) {
  const [provider, setProvider] = useState(settings.provider);
  const [model, setModel] = useState(settings.model || PRESETS[0].model);
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl || PRESETS[0].baseUrl);
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const preset = PRESETS.find((item) => item.baseUrl === baseUrl);
  const keyKnown = settings.keyOrigins.includes(originOf(baseUrl));
  const testing = useRef<AbortController | null>(null);
  useEffect(() => () => testing.current?.abort(), []);
  const assigned = (Object.keys(settings.taskModels ?? {}) as ModelTask[]).map((task) => {
    const profile = settings.taskModels?.[task]?.profileName;
    return profile ? `${TASKS[task]}「${profile}」` : TASKS[task];
  });

  function changeAddress(next: string) {
    if (next !== baseUrl) setApiKey('');
    setBaseUrl(next);
    setResult(null);
  }

  async function run(work: (input: ModelSettingsInput) => Promise<{ ok: boolean; message: string }>) {
    if (busy || stale) return;
    setBusy(true);
    setResult(null);
    try {
      setResult(await work({ provider, model, baseUrl, apiKey: apiKey.trim() || null, expectedVersion: settings.version }));
    } catch (error) {
      if (error instanceof ApiError && error.code === 'profiles_changed') setStale(true);
      const stopped = error instanceof ApiError && error.code === 'operation_cancelled';
      setResult({ ok: false, message: stopped ? '已停止测试' : errorText(error, '操作失败') });
    } finally {
      testing.current = null;
      setBusy(false);
    }
  }

  async function reload() {
    setBusy(true);
    try {
      const fresh = await getModelSettings();
      onSaved(fresh);
      setProvider(fresh.provider);
      setBaseUrl(fresh.baseUrl || PRESETS[0].baseUrl);
      setModel(fresh.model || PRESETS[0].model);
      setApiKey('');
      setStale(false);
      modelChanged();
      setResult({ ok: true, message: '已加载最新设置，请核对后再操作' });
    } catch {
      setResult({ ok: false, message: '暂时无法读取最新设置，请稍后重试' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => {
      event.preventDefault();
      void run(async (input) => {
        onSaved(await saveModelSettings(input));
        modelChanged();
        setApiKey('');
        return { ok: true, message: input.provider === 'fake' ? '已切换到离线演示' : '已保存，下一次提问就会用它' };
      });
    }}>
      {settings.profileName && <div className="profile-tools">
        <span className="panel-description">当前对话模板「{settings.profileName}」</span>
        {!stale && !settings.locked && <button type="button" className="text-button" disabled={busy}
          onClick={() => void reload()}>重新加载设置</button>}
      </div>}
      <fieldset className="choice-group" disabled={settings.locked || busy || stale}>
        <legend>模型</legend>
        <label className="choice">
          <input type="radio" name="provider" checked={provider === 'fake'} onChange={() => {
            setApiKey(''); setProvider('fake'); setResult(null);
          }} />
          离线演示
        </label>
        <label className="choice">
          <input type="radio" name="provider" checked={provider === 'openai'} onChange={() => { setProvider('openai'); setResult(null); }} />
          接入真正的模型
        </label>
      </fieldset>
      {settings.locked && (
        <p className="warning-banner">{settings.problem ?? '模型由启动时的环境变量 LLM_PROVIDER 指定，这里改不了。去掉那个变量再启动，就能在这里设置。'}</p>
      )}
      {provider === 'fake' ? (
        <p className="panel-description">对话使用固定的占位回答，不调用在线模型。<Hint id="settings.offline" inline>适合先熟悉怎么分支、怎么用图谱。</Hint></p>
      ) : (
        <fieldset className="field-group" disabled={settings.locked || busy || stale}>
          <div className="preset-row">
            {PRESETS.filter((item) => !onPhone || item.id !== 'ollama').map((item) => (
              <button
                type="button"
                key={item.id}
                className={`preset ${item.id === preset?.id ? 'active' : ''}`}
                onClick={() => {
                  changeAddress(item.baseUrl);
                  setModel(item.model);
                  setResult(null);
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
          {preset && <Hint id="settings.preset" className="panel-description">{preset.hint}</Hint>}
          <label>接口地址<input value={baseUrl} spellCheck={false} onChange={(event) => changeAddress(event.target.value)} /></label>
          <label>模型名称<input value={model} spellCheck={false} onChange={(event) => { setModel(event.target.value); setResult(null); }} /></label>
          <label>
            API 密钥
            <input
              type="password"
              autoComplete="off"
              value={apiKey}
              placeholder={keyKnown ? '这个地址已经有密钥，留空就继续用' : preset?.id === 'ollama' ? '本机服务可以不填' : '粘贴这个服务商给你的密钥'}
              onChange={(event) => { setApiKey(event.target.value); setResult(null); }}
            />
          </label>
          <p className="panel-description">
            密钥只存在{onPhone ? '这台手机的应用里' : '这台电脑你的用户目录里'}，不会再显示出来。
            提问、相关的上文和知识卡会发给上面这个地址，费用由那家服务商收取。
            测试连接只发一句“只回复两个字：正常”，调用一次，输出上限 256 token。
          </p>
        </fieldset>
      )}
      {!!assigned.length && <p className="warning-banner">
        {assigned.join('、')} 另有分配，可能调用其他模型。
        {provider === 'fake' && '保存离线演示会同时取消这些分配。'}
      </p>}
      {result && <p role="status" className={result.ok ? 'result-ok' : 'error-text'}>{result.message}</p>}
      {stale ? <div className="modal-actions">
        <button type="button" className="button secondary" disabled={busy} onClick={() => void reload()}>放弃本次输入，重新加载设置</button>
      </div> : <div className="modal-actions">
        {busy && testing.current ? (
          <button type="button" className="button secondary" onClick={() => testing.current?.abort()}>停止测试</button>
        ) : provider === 'openai' && (
          <button type="button" className="button secondary" disabled={busy || settings.locked} aria-busy={busy} onClick={() => {
            if (testing.current) return;
            const controller = new AbortController();
            testing.current = controller;
            void run((input) => testModelSettings(input, controller.signal));
          }}>
            {busy ? '请稍等…' : '测试连接'}
          </button>
        )}
        <button className="button primary" disabled={busy || settings.locked}>保存模型设置</button>
      </div>}
      <button type="button" className="model-profile-link" disabled={busy} onClick={onProfiles}>
        模型模板与任务分配 <span aria-hidden="true">›</span>
      </button>
    </form>
  );
}
