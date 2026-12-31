import { useEffect, useRef, useState, type Dispatch, type SetStateAction, type ReactNode } from 'react';
import { ApiError, errorText, getModelSettings, saveModelSettings, testModelSettings } from '../../shared/api';
import { StorageManager } from './StorageManager';
import { Hint } from '../../shared/Hint';
import { useHints, type HintMode } from '../../shared/hints';
import { Modal } from '../../shared/Modal';
import { modelChanged } from '../../shared/modelRevision';
import { localAddress, originOf, TASKS, usesLocalIntent } from '../../shared/profileTemplate';
import { androidVersion, noMenuBar, onPhone, realModelOnly } from '../../shared/shell';
import { APPEARANCES, applyTheme, readAppearance } from '../../shared/theme';
import type { ModelSettings, ModelSettingsInput, ModelTask } from '../../shared/types';
import { configure, finishes, float, useCompanion } from '../companion/signals';
import { canFloat } from '../companion/window';
import { localResources } from '../intent/preferences';
import type { PredictionActivity } from '../intent/jobs';
import { LocalIntentPanel } from './LocalIntentPanel';
import { ModelPending } from './ModelPending';
import { ProfileManager } from './ProfileManager';
import { ConnectionFields } from './ConnectionFields';
import { IntentPreferences } from './IntentPreferences';
import { AutomationPreferences } from './AutomationPreferences';
import { FontPreferences } from './FontPreferences';
import { TextSizePreferences } from './TextSizePreferences';
import { DEFAULT_PRESET } from './presets';
import './settingsMenu.css';

interface SettingsDialogProps {
  activePredictions: () => PredictionActivity[];
  focus?: 'secret' | 'model' | 'intent' | 'storage';
  retrySettings?: () => void;
  onClean: (id: string, revision: string) => Promise<void>;
  settings: ModelSettings | null;
  onSaved: Dispatch<SetStateAction<ModelSettings | null>>;
  onClose: () => void;
  children?: ReactNode;
}

const groups = [
  { label: '模型', pages: [['model', '模型管理'], ['tasks', '任务分配']], icon: 'M12 2 3 7v10l9 5 9-5V7l-9-5ZM3 7l9 5 9-5M12 12v10' },
  { label: '智能辅助', pages: [['automation', '自动化'], ['intent', '意图识别']], icon: 'M12 2 4 14h7l-1 8 10-13h-8l1-7Z' },
  { label: '外观与提示', pages: [['appearance', '外观与提示']], icon: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18ZM12 3v18M16 6v12' },
  { label: '数据与版本', pages: [['storage', '数据与版本']], icon: 'M3 6c0-4 18-4 18 0S3 10 3 6ZM3 6v12c0 4 18 4 18 0V6M3 12c0 4 18 4 18 0' },
] as const;
type Section = typeof groups[number]['pages'][number][0];

export function SettingsDialog({ settings, retrySettings, onSaved, onClose, onClean, children, focus, activePredictions }: SettingsDialogProps) {
  const [selected, select] = useState<Section | undefined>(focus === 'secret' ? 'model' : focus);
  const [jump, point] = useState<'intent' | 'local' | 'templates'>();
  const [loaded, setLoaded] = useState(false);
  const [connection, resetConnection] = useState(0);
  const page = selected ?? 'model';
  const group = groups.find(item => item.pages.some(([id]) => id === page)) ?? groups[0];
  const version = page === 'storage' && androidVersion();
  const view = page === 'tasks' ? 'tasks' : page === 'model' && jump === 'templates' ? 'templates' : undefined;
  const panel = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLElement>(null);
  const templateBack = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focus === 'storage') { select('storage'); point(undefined); }
  }, [focus]);

  function go(to?: Section, target?: typeof jump) {
    select(to);
    point(target);
    if (to === 'tasks' || target === 'templates') setLoaded(true);
    requestAnimationFrame(() => {
      if (to && panel.current) {
        panel.current.scrollTop = 0;
        if (!target || target === 'local') panel.current.focus({ preventScroll: true });
      } else menu.current?.querySelector<HTMLButtonElement>('[data-page="' + group.pages[0][0] + '"]')?.focus();
    });
  }

  function profilesSaved(next: ModelSettings) {
    if (settings && (settings.provider !== next.provider || settings.model !== next.model
        || settings.baseUrl !== next.baseUrl || settings.profileName !== next.profileName)) {
      resetConnection(n => n + 1);
    }
    onSaved(old => ({ ...next, localIntent: old?.localIntent ?? next.localIntent }));
  }

  // 安卓的系统返回与页内返回走同一路径。模板编辑中仍遵守原先的保存锁。
  const templates = view === 'templates';
  const previous = jump === 'intent' ? 'intent' : jump === 'local' ? 'tasks' : undefined;
  function label(id?: Section) {
    for (const item of groups) {
      const match = item.pages.find(([key]) => key === id);
      if (match) return match[1];
    }
    return '设置';
  }
  function back() {
    if (templates && templateBack.current) templateBack.current.click();
    else if (previous || matchMedia('(max-width: 680px)').matches) go(previous);
    else onClose();
  }
  return (
    <Modal title="设置" wide onClose={onClose} step={onPhone && selected ? {
      title: templates ? '模型模板' : label(selected), back, label: templates ? undefined : '返回' + label(previous),
    } : undefined}>
      <div className="settings-menu" data-index={!selected || undefined}>
        <nav ref={menu} aria-label="设置分类">
          {groups.map(item => {
            const [[first]] = item.pages;
            return <button key={first} type="button" data-page={first} aria-current={item === group ? 'page' : undefined}
              onClick={() => go(first)}>
              <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" fill="none"
                stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={item.icon} /></svg>
              {item.label}<span aria-hidden="true">›</span>
            </button>;
          })}
        </nav>
        <div ref={panel} className="settings-panel" tabIndex={-1}>
          {!onPhone && !templates && <button className="settings-return text-button" type="button" onClick={() => go()}>
            <span aria-hidden="true">‹</span> 返回设置
          </button>}
          {group.pages.length > 1 && <div className="settings-tabs" role="group" aria-label={group.label + '设置'}>
            {group.pages.map(([id, label]) => <button key={id} type="button" data-tab={id} aria-pressed={id === page}
              onClick={() => go(id)}>{label}</button>)}
          </div>}
          {/* 切页时保留未提交的表单。密钥不持久化，离开模型管理即停止状态轮询。 */}
          {!settings && (page === 'model' || page === 'tasks') && <ModelPending retry={retrySettings} />}
          {settings && <div hidden={page !== 'model' || !!view}>
            {page === 'model' && !view && settings.localIntent && <LocalIntentPanel state={settings.localIntent}
              legacy={!settings.intentSource} minutes={localResources(settings).idleSeconds / 60} onSaved={onSaved} open={jump === 'local'} />}
            <ModelForm key={connection} settings={settings} focus={focus === 'model' || focus === 'secret' ? focus : undefined}
              onSaved={next => {
                if (next.version !== settings.version) setLoaded(false);
                onSaved(next);
              }} onProfiles={() => go('model', 'templates')} />
          </div>}
          {loaded && settings && <div hidden={!view}>
            <ProfileManager settings={settings} view={view} focusIntent={jump === 'intent'} tab={templateBack}
              onSaved={profilesSaved} onManage={() => go('model', 'local')} onBack={() => go('model')} />
          </div>}
          {page === 'automation' && <AutomationPreferences settings={settings} predictions={activePredictions()}
            onIntent={() => go('intent')} onTasks={() => go('tasks')} />}
          {page === 'intent' && <IntentPreferences settings={settings} onAutomation={() => go('automation')} onTasks={() => go('tasks', 'intent')} />}
          {page === 'appearance' && <Preferences />}
          {version && <div className="android-version"><strong>当前版本</strong><span>{version}</span></div>}
          {page === 'storage' && <><StorageManager onClean={onClean} />{children}</>}
        </div>
      </div>
    </Modal>
  );
}

const HINT_MODES: Array<{ id: HintMode; label: string }> = [
  { id: 'never', label: '永不' }, { id: 'first', label: '仅初次显示' }, { id: 'always', label: '一直' },
];
const PROVIDERS = [{ id: 'fake', label: '离线演示' }, { id: 'openai', label: '接入真正的模型' }] as const;

function Choices<T extends string>({ title, name, choices, current, disabled, children, onPick }: {
  title: string; name: string; choices: ReadonlyArray<{id:T; label:string}>; current: T; disabled?: boolean;
  children?: ReactNode; onPick: (id:T) => void;
}) {
  return <fieldset className="choice-group" disabled={disabled}>
    <legend>{title}</legend>
    {choices.map(({id, label}) => <label key={id} className="choice">
      <input type="radio" name={name} checked={id === current} onChange={() => onPick(id)} />
      {name === 'theme' && <span className="theme-swatch" data-theme={id} />}
      {label}
    </label>)}
    {children}
  </fieldset>;
}

const FINISHES = finishes.map((label, id) => ({ id:String(id), label }));

function Preferences() {
  const pet = useCompanion();
  const [theme, setTheme] = useState(readAppearance);
  const { mode, seen, setMode, forget } = useHints();
  return <>
    <Choices name="theme" title="外观 · 选择后立即生效" choices={APPEARANCES} current={theme} onPick={value => {
      applyTheme(value); setTheme(value);
    }} />
    {!noMenuBar && <FontPreferences />}
    <TextSizePreferences />
    <Choices name="hints" title={onPhone ? '设置页说明文字' : '说明文字'} choices={HINT_MODES} current={mode} onPick={setMode}>
      <button type="button" className="text-button branch-button" disabled={mode !== 'first' || !Object.keys(seen).length} onClick={forget}>
        重新显示初次说明
      </button>
    </Choices>
    {pet.awake && <Choices name="companion" title="桌宠 · 卫星材质" choices={FINISHES} current={String(pet.finish)}
      onPick={value => configure({finish:Number(value)})}>
      {canFloat && <button type="button" className="text-button" onClick={() => float(!pet.pinned)}>{pet.pinned ? '收回桌宠' : '悬浮到桌面'}</button>}
      <button type="button" className="text-button branch-button" onClick={() => configure({awake:false})}>变回标志</button>
    </Choices>}
  </>;
}

interface ModelFormProps {
  focus?: 'secret' | 'model';
  settings: ModelSettings;
  onSaved: (settings: ModelSettings) => void;
  onProfiles?: () => void;
  first?: boolean;
}

type ModelResult = { ok: boolean; message: string; code?: string; latencyMs?: number | null };

function fieldIssue(result: ModelResult | null) {
  if (!result || result.ok) return;
  switch (result.code) {
    case 'llm_auth_failed': return { field: 'secret' as const, message: '服务商提示 API 密钥无效。请重新粘贴这个地址对应的密钥。' };
    case 'llm_not_configured': return { field: 'secret' as const, message: '请填写这个地址对应的 API 密钥。' };
    case 'llm_forbidden': return { field: 'secret' as const, message: '当前账号没有访问此模型的权限。请换用有权限的密钥。' };
    case 'llm_model_not_found': return { field: 'model' as const, message: '当前接口找不到这个模型。请核对模型名称和接口地址。' };
  }
}

export function ModelForm({ settings, onSaved, onProfiles, focus, first }: ModelFormProps) {
  const [provider, setProvider] = useState<ModelSettings['provider']>(realModelOnly ? 'openai' : settings.provider);
  const [model, setModel] = useState(settings.model || DEFAULT_PRESET.model);
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl || DEFAULT_PRESET.baseUrl);
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [result, setResult] = useState<ModelResult | null>(null);
  const issue = fieldIssue(result);
  const locked = settings.locked || busy || stale;
  const keyKnown = settings.keyOrigins.includes(originOf(baseUrl))
    && !(settings.chatReady === false && settings.provider !== 'fake' && originOf(settings.baseUrl) === originOf(baseUrl));
  const testing = useRef<AbortController | null>(null);
  useEffect(() => () => testing.current?.abort(), []);
  const assigned = (Object.keys(settings.taskModels ?? {}) as ModelTask[])
    .filter(task => task !== 'relation' && (task !== 'intent' || !usesLocalIntent(settings))).map((task) => {
    const profile = settings.taskModels?.[task]?.profileName;
    return profile ? `${TASKS[task]}「${profile}」` : TASKS[task];
  });

  async function run(work: (input: ModelSettingsInput) => Promise<ModelResult>) {
    if (locked) return;
    setBusy(true);
    setResult(null);
    try {
      setResult(await work({ provider, model, baseUrl, apiKey: apiKey.trim() || null, expectedVersion: settings.version }));
    } catch (error) {
      if (error instanceof ApiError && error.code === 'profiles_changed') setStale(true);
      const stopped = error instanceof ApiError && error.code === 'operation_cancelled';
      setResult({ ok: false, message: stopped ? '已停止测试' : errorText(error, '操作失败'),
        code: error instanceof ApiError ? error.code : undefined });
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
      setProvider(realModelOnly ? 'openai' : fresh.provider);
      setBaseUrl(fresh.baseUrl || DEFAULT_PRESET.baseUrl);
      setModel(fresh.model || DEFAULT_PRESET.model);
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
    <form className="model-form" onSubmit={(event) => {
      event.preventDefault();
      void run(async (input) => {
        onSaved(await saveModelSettings(input));
        modelChanged();
        setApiKey('');
        return { ok: true, message: input.provider === 'fake' ? '已切换到离线演示' : '已保存，下一次提问就会用它' };
      });
    }}>
      {onProfiles && <div className="profile-tools model-heading">
        <h3>API 连接</h3>
        <button type="button" className="text-button" disabled={busy} onClick={onProfiles}>
          模型模板 <span aria-hidden="true">›</span>
        </button>
      </div>}
      {!first && settings.profileName && <div className="profile-tools">
        <span className="panel-description">当前对话模板「{settings.profileName}」</span>
        {!stale && !settings.locked && <button type="button" className="text-button" disabled={busy}
          onClick={() => void reload()}>重新加载设置</button>}
      </div>}
      {!realModelOnly && <Choices title="模型" name="provider" choices={PROVIDERS} current={provider} disabled={locked}
        onPick={next => { setApiKey(''); setProvider(next); setResult(null); }} />}
      {settings.locked && (
        <p className="warning-banner">{settings.problem ?? '模型由启动时的环境变量 LLM_PROVIDER 指定，这里改不了。去掉那个变量再启动，就能在这里设置。'}</p>
      )}
      {provider === 'fake' ? (
        <p className="panel-description">对话使用固定的占位回答，不调用在线模型。<Hint id="settings.offline" inline>适合先熟悉怎么分支、怎么用图谱。</Hint></p>
      ) : (
        <fieldset className="field-group" disabled={locked}>
          <ConnectionFields version={settings.version} locked={locked} first={first}
            baseUrl={baseUrl} model={model} secret={apiKey} saved={keyKnown} focus={focus} issue={issue}
            onAddress={(url, item) => { setBaseUrl(url); if (item) setModel(item.model); setResult(null); }}
            onModel={value => { setModel(value); setResult(null); }}
            onSecret={value => { setApiKey(value); setResult(null); }} />
          <p className="panel-description">
            {localAddress(baseUrl)
              ? '请确认服务实际在本机推理。云端型号或中转服务可能转发内容并收费。'
              : <>密钥保存在{onPhone ? '这台手机的应用里' : '本机用户目录'}。提问和所需上下文将发给该服务，可能收费。</>}
            {!first && '测试连接只发一次“只回复两个字：正常”，最多输出 256 token。'}
          </p>
        </fieldset>
      )}
      {!!assigned.length && <p className="warning-banner">
        {assigned.join('、')} 另有分配，可能调用其他模型。
        {provider === 'fake' && '保存离线演示会同时取消这些分配。'}
      </p>}
      {!issue && result && <p role="status" className={result.ok ? 'result-ok' : 'error-text'}>{result.message}
        {result.ok && result.latencyMs != null && ` · ${result.latencyMs} ms`}
      </p>}
      {!first && !stale && !settings.locked && <p className="panel-description model-save-note">
        {provider === 'openai' && '测试连接不会保存。'}修改后请点「保存模型设置」使更改生效。
      </p>}
      {stale ? <div className="modal-actions">
        <button type="button" className="button secondary" disabled={busy} onClick={() => void reload()}>放弃本次输入，重新加载设置</button>
      </div> : <div className="modal-actions">
        {busy && testing.current ? (
          <button type="button" className="button secondary" onClick={() => testing.current?.abort()}>停止测试</button>
        ) : !first && provider === 'openai' && (
          <button type="button" className="button secondary" disabled={busy || settings.locked} aria-busy={busy} onClick={() => {
            if (testing.current) return;
            const controller = new AbortController();
            testing.current = controller;
            void run((input) => testModelSettings(input, controller.signal));
          }}>
            {busy ? '请稍等…' : '测试连接'}
          </button>
        )}
        <button className="button primary" disabled={locked}>{first ? '保存并继续' : '保存模型设置'}</button>
      </div>}
    </form>
  );
}
