import { useId, useRef, useState, type ReactNode } from 'react';
import { errorText, getModelProfiles, getModelSettings, saveChatQuick } from '../../shared/api';
import { isComposingKey, isSubmitKey, singlePress } from '../../shared/keyboard';
import { modelChanged } from '../../shared/modelRevision';
import type { ChatQuickInput, ListedModel, ModelSettings } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import { useRead } from '../../shared/useRead';
import { amount, effortName, useQuickCatalog, useQuickHover, useQuickPopup } from './chatQuick';
import './chatQuick.css';

interface Props {
  settings: ModelSettings;
  saved: (settings: ModelSettings) => void;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
}

const titles = { model: '对话模型', effort: '思考程度', budget: '上下文预算' };
const overview = '对话快捷设置';
const paths = {
  model: 'M12 3 3 8v9l9 5 9-5V8L12 3ZM3 8l9 5 9-5M12 13v9',
  effort: 'M9 18c0-4-4-4-4-9a7 7 0 1 1 14 0c0 5-4 5-4 9H9Zm1 3h4M12 18v-7m-2-1 2 2 2-2',
  budget: 'M5 3H3v18h2m14 0h2V3h-2M7 8h10M7 12h10M7 16h6',
};
type Menu = keyof typeof titles;
type Change = Omit<ChatQuickInput, 'profileId' | 'expectedVersion'>;
type Pick = (change: Change) => void;

function Option({ name, active, action, children, disabled }: {
  name: string; active: boolean; action: () => void; children: ReactNode; disabled?: boolean;
}) {
  return <button type="button" className="cq-option" aria-label={name} aria-pressed={active}
    disabled={disabled} onClick={action} onKeyDown={singlePress}>
    <span>{children}</span>
    {active && <svg aria-hidden="true" viewBox="0 0 20 20"><path d="M4 10l4 4 8-8" /></svg>}
  </button>;
}

function Models({ settings, rows, pick, pending }: {
  settings: ModelSettings; rows?: ListedModel[]; pick: Pick; pending: boolean;
}) {
  const [search, setSearch] = useState('');
  // 左栏负责切换连接。这里只取原型号，目录缺失时也能撤销型号覆盖。
  const { data, error } = useRead([settings.version], getModelProfiles, '读取模板失败，请重新打开。');
  if (data && data.version !== settings.version) return <p role="alert">模板已更改，请重新加载设置。</p>;
  const original = data?.profiles.find(p => p.id === settings.chatQuick?.profileId)?.model;
  const filtered = rows?.filter(item => item.id.toLowerCase().includes(search.trim().toLowerCase()));
  return <>
    {error && <p role="alert">{error}</p>}
    {!pending && original && original !== settings.model && !rows?.some(m => m.id === original) &&
      <Option name="恢复模板型号" active={false} action={() => pick({ model: original })}>
        恢复模板型号<small>{original}</small>
      </Option>}
    {rows && rows.length > 12 && <input form="" type="search" aria-label="搜索型号" placeholder="搜索型号"
      value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => {
        if (isSubmitKey(e.nativeEvent)) e.preventDefault();
      }} />}
    {filtered?.map(item =>
      <Option key={item.id} name={'型号 ' + item.id} active={settings.model === item.id}
        action={() => pick({ model: item.id, contextWindow: item.contextWindow })}>
        <span>{item.id}{item.id === original && <small>模板默认</small>}</span>
        {item.contextWindow && <small>{amount(item.contextWindow)} token</small>}
      </Option>
    )}
    {filtered && !filtered.length && <p>没有匹配的对话型号。</p>}
    <p>下次提问使用所选型号。服务商会收到问题和上文，可能收费。</p>
  </>;
}

function Budget({ settings, model, pending, pick }: {
  settings: ModelSettings; model?: ListedModel; pending: boolean; pick: Pick;
}) {
  const { defaultBudget, inputBudget, outputLimit } = settings.chatQuick!;
  const [custom, setCustom] = useState('');
  const windowSize = model?.contextWindow;
  const reserved = outputLimit ?? Math.max(1, Math.min(8192, Math.floor((windowSize ?? 0) / 8)));
  const maximum = Math.min(2000000, windowSize == null ? 2000000 : windowSize - reserved);
  const valid = /^\d+$/.test(custom) && Number(custom) >= 128 && Number(custom) <= maximum;
  const choices = [2, 4, 8, 16, 32, 64, 128, 256, 512, 1024].map(k => k * 1024).filter(n => n <= maximum);
  if (model?.contextWindow && maximum >= 128 && !choices.includes(maximum)) choices.push(maximum);
  const apply = () => valid && !pending && pick({ inputBudget: Number(custom) });
  const clipped = defaultBudget > maximum;
  return <>
    <Option name="自动" active={inputBudget == null && !clipped} disabled={pending || maximum < 128}
      action={() => pick({inputBudget: null})}>
      自动<small>{clipped ? '按窗口调整为 ' : '沿用默认 '}{Math.max(0, Math.min(defaultBudget, maximum)).toLocaleString()}</small>
    </Option>
    {pending ? null : <>
      {windowSize ? <p>窗口 {windowSize.toLocaleString()} token
        {model?.maxOutputTokens && ' · 最大输出 ' + model.maxOutputTokens.toLocaleString()}。
        输入预算为回答预留 {reserved.toLocaleString()} token。</p>
        : <p>未获取到窗口大小，请按模型可用空间选择。</p>}
      {(inputBudget ?? defaultBudget) > maximum && <p role="alert">当前预算超出可用窗口，请重新选择。</p>}
      {maximum < 128 ? <p role="alert">窗口剩余空间不足，请先调整模板的输出上限。</p> : <>
        <div className="cq-presets">
          {choices.map(n => <Option key={n} name={amount(n)} active={n === inputBudget}
            action={() => pick({ inputBudget: n })}>{amount(n)}</Option>)}
        </div>
        <div className="cq-custom">
          <input form="" type="number" aria-label="自定义输入预算" inputMode="numeric" min={128} max={maximum}
            value={custom} placeholder={'自定义 · 128–' + maximum.toLocaleString()}
            aria-invalid={!!custom && !valid} onChange={e => setCustom(e.target.value)}
            onKeyDown={e => {
              if (!isSubmitKey(e.nativeEvent)) return;
              e.preventDefault();
              if (!e.repeat) apply();
            }} />
          <button type="button" className="button secondary" disabled={!valid} onClick={apply}>应用</button>
        </div>
        {custom && !valid && <p role="alert">请输入 128 至 {maximum.toLocaleString()} 之间的整数。</p>}
      </>}
    </>}
    <p>只调整输入预算，不扩大可读取的范围。输入越多，费用可能越高。</p>
  </>;
}

export function ChatQuickSettings({ settings, saved, disabled, onBusy }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const dot = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [visible, show] = useState<{ tab: Menu | 'home'; version: number }>();
  const [busy, saving] = useState(false);
  const [error, warn] = useState('');
  const { chatQuick: quick, version } = settings;
  const locked = settings.locked || !quick || version == null;
  const open = !locked && !disabled && visible?.version === version ? visible?.tab : undefined;
  if (visible && !open) show(undefined);
  const close = useEvent(() => { if (!busy) show(undefined); });
  const popup = useQuickPopup(host, open, close);
  const catalog = useQuickCatalog(settings, !!open && open !== 'home');
  const rows = catalog.data?.models.filter(m => !m.embeddingOnly);
  const model = rows?.find(item => item.id === settings.model);
  const efforts = [...(model?.canDisableThinking ? ['none'] : []), ...(model?.reasoningEfforts ?? [])];
  const pending = !catalog.data && !catalog.error;
  const labels = {
    model: settings.model,
    effort: effortName(quick?.effort),
    budget: quick?.inputBudget ? amount(quick.inputBudget) : '自动',
  };

  async function pick(change: Change) {
    if (!quick || version == null || busy || !open) return;
    if (change.model === settings.model ||
        ('effort' in change && change.effort === (quick.effort ?? null)) ||
        (change.inputBudget != null && change.inputBudget === quick.inputBudget)) return close();
    saving(true);
    onBusy(true);
    warn('');
    try {
      const fresh = await saveChatQuick({
        expectedVersion: version, profileId: quick.profileId,
        contextWindow: change.model ? undefined : model?.contextWindow,
        ...change,
      });
      saved(fresh);
      modelChanged();
      show(undefined);
    } catch (cause) {
      const fresh = await getModelSettings().catch(() => undefined);
      if (fresh?.version != null && fresh.version !== version) {
        saved(fresh);
        modelChanged();
        show({ tab: 'home', version: fresh.version });
        warn('模型设置已更新，请核对当前选择。');
      } else warn(errorText(cause, '未能保存，请重试。'));
    } finally {
      saving(false);
      onBusy(false);
    }
  }

  function navigate(tab: Menu | 'home') {
    if (busy || locked || disabled) return;
    warn('');
    show({ tab, version: version! });
  }
  const hover = useQuickHover(busy ? undefined : open, navigate);
  const detail = open && open !== 'home' ? open : undefined;

  return <div className="chat-quick" role="group" aria-label={overview} ref={host}
    onKeyDown={e => {
      if (!open || e.key !== 'Escape' || isComposingKey(e.nativeEvent)) return;
      e.preventDefault();
      e.stopPropagation();
      close();
      dot.current?.focus({ preventScroll: true });
    }}>
    <button type="button" ref={dot} className="cq-dot" aria-label={overview}
      title={locked ? '当前连接不允许修改设置' : '对话快捷设置 · 模型、思考程度和上下文'}
      disabled={locked || disabled || busy} aria-haspopup="dialog" aria-expanded={!!open}
      data-model-back={open === 'home' || undefined}
      aria-controls={open ? id : undefined} onKeyDown={singlePress}
      onClick={() => open ? close() : navigate('home')} />
    {open && quick && <div className="cq-menus" ref={popup}>
      <div role="dialog" id={id} aria-label={overview} data-page="home" className="cq-popup" tabIndex={-1}>
        {!detail && error && <p role="alert">{error}</p>}
        {(Object.keys(titles) as Menu[]).map(tab =>
          <button type="button" key={tab} className="cq-trigger" aria-label={titles[tab] + ' · ' + labels[tab]}
            aria-haspopup="dialog" aria-expanded={detail === tab} aria-controls={detail === tab ? id + '-sub' : undefined}
            disabled={busy} onKeyDown={singlePress} {...hover(tab)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={paths[tab]} /></svg>
            {titles[tab]}<span>{labels[tab]}</span>
          </button>
        )}
      </div>
      {detail && <div key={detail} role="dialog" id={id + '-sub'} aria-label={titles[detail]} data-page={detail}
        className="cq-popup" tabIndex={-1} aria-busy={busy || pending}>
      <div className="cq-title">
        <button type="button" className="icon-button" aria-label="返回快捷设置" data-model-back disabled={busy}
          onKeyDown={singlePress} onClick={() => navigate('home')}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7" /></svg>
        </button>
        <strong>{titles[detail]}</strong>
        <button type="button" className="text-button" disabled={pending || busy} onClick={catalog.refresh}>刷新</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {catalog.error && <p role="alert">{catalog.error}</p>}
      {pending && <p role="status">正在获取模型列表…</p>}
      {catalog.data?.partial && <p>服务只返回了部分型号。</p>}
      {catalog.data && !model && <p>当前型号未在列表中，请核对连接或重新选择。</p>}
      <fieldset disabled={busy}>
        {open === 'model' && <Models settings={settings} rows={rows} pick={pick} pending={pending} />}
        {open === 'effort' && <>
          <Option name="跟随默认" active={!quick.effort} action={() => pick({effort:null})}>
            跟随默认<small>{model?.defaultEffort ? effortName(model.defaultEffort) : '由服务决定'}</small>
          </Option>
          {efforts.map(effort =>
            <Option name={effortName(effort)} key={effort} active={effort === quick.effort}
              action={() => pick({effort})}>{effortName(effort)}</Option>)}
          {catalog.data && quick.effort && !efforts.includes(quick.effort)
            ? <p role="alert">目录未列出当前思考档位，请重新选择。</p>
            : !pending && !efforts.length && <p>当前型号未提供思考档位。</p>}
          <p>思考程度越高，回答可能越慢、费用越高。</p>
        </>}
        {open === 'budget' && <Budget settings={settings} model={model} pending={pending} pick={pick} />}
      </fieldset>
      </div>}
    </div>}
  </div>;
}
