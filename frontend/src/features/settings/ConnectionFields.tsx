import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, getModelCatalog } from '../../shared/api';
import { Hint } from '../../shared/Hint';
import { singlePress } from '../../shared/keyboard';
import { useLeaving } from '../../shared/Linger';
import { localAddress } from '../../shared/profileTemplate';
import type { CatalogRequest, ModelCatalog } from '../../shared/types';
import { CatalogChoices } from './CatalogChoices';
import { CUSTOM, PRESETS, type ModelPreset } from './presets';
import './modelCatalog.css';

interface Fields {
  first?: boolean;
  baseUrl: string; model: string; secret: string; saved: boolean; template?: boolean;
  version?: number; profileId?: string; locked: boolean;
  focus?: 'secret' | 'model';
  issue?: { field: 'secret' | 'model'; message: string };
  onAddress: (url: string, preset?: ModelPreset) => void;
  onSecret: (value: string) => void;
  onModel: (value: string) => void;
}

type Lookup = { status: 'idle' | 'loading' }
  | { status: 'failed'; message: string; key: boolean }
  | { status: 'ready'; data: ModelCatalog; expanded: boolean; automatic?: boolean };

function failure(error: unknown, address: string): Lookup {
  const code = error instanceof ApiError ? error.code : undefined;
  const key = code === 'llm_auth_failed' || code === 'llm_not_configured';
  const offline = code === 'catalog_unreachable' || code === 'catalog_timeout';
  let message = '暂时无法获取列表，请稍后重试或手动填写模型名称。';
  if (offline && address === 'http://localhost:11434/v1') message = '连不上 Ollama。请先启动 Ollama，再重新获取。';
  else if (offline && address === 'http://localhost:1234/v1') message = '连不上 LM Studio。请先启动本地服务器，再重新获取。';
  else if (error instanceof ApiError && error.status && error.code !== 'incomplete') message = error.message;
  return { status: 'failed', message, key };
}

/** 快速设置和模板共用这一处地址切换。只有地址没变时才允许保留刚输入的密钥。 */
export function ConnectionFields({ baseUrl, model, secret, saved, template, version, profileId, locked,
  focus, issue, onAddress, onSecret, onModel, first }: Fields) {
  const preset = PRESETS.find(item => item.baseUrl === baseUrl) ?? CUSTOM;
  const [expanded, setExpanded] = useState(false);
  const compact = first && !expanded && !!preset.model && model === preset.model && issue?.field !== 'model';
  const [lookup, setLookup] = useState<Lookup>({ status: 'idle' });
  const flight = useRef<AbortController | null>(null);
  const canFill = useRef(false);
  const customDraft = useRef({ baseUrl:'', model:'' });
  const addressInput = useRef<HTMLInputElement>(null);
  const focusCustom = useRef(false);
  const keyInput = useRef<HTMLInputElement>(null);
  const modelInput = useRef<HTMLInputElement>(null);
  const messageId = useId();
  const statusId = useId();
  const leaving = useLeaving();
  const legacy = /^https:\/\/api\.deepseek\.com(?:\/|$)/i.test(baseUrl.trim()) && model.trim().toLowerCase() === 'deepseek-chat';
  useEffect(() => {
    if (!issue) return;
    const input = issue.field === 'secret' ? keyInput.current : modelInput.current;
    input?.focus();
    input?.select();
  }, [issue?.field, issue?.message]);
  // 切换服务或密钥时同步丢弃旧目录。保存、测试、重新加载与关闭弹窗也会使在途结果失效。
  useLayoutEffect(() => {
    customDraft.current = { baseUrl:'', model:'' };
    setLookup({ status: 'idle' });
    return () => { flight.current?.abort(); flight.current = null; };
  }, [locked, version, profileId, leaving]);

  function reset() {
    flight.current?.abort();
    flight.current = null;
    setLookup({ status: 'idle' });
  }

  async function load(input: CatalogRequest, autoFill = false) {
    if (locked || leaving) return;
    flight.current?.abort();
    const controller = new AbortController();
    flight.current = controller;
    canFill.current = autoFill;
    setLookup({ status: 'loading' });
    try {
      const data = await getModelCatalog(input, controller.signal);
      if (flight.current !== controller) return;
      const only = data.models.length === 1 ? data.models[0] : undefined;
      const automatic = !!only && canFill.current && !data.partial && !only.cloud && !only.embeddingOnly;
      if (automatic && only) onModel(only.id);
      setLookup({ status: 'ready', data, expanded: !!data.models.length && !automatic, automatic });
    } catch (error) {
      if (flight.current !== controller) return;
      const failed = failure(error, input.baseUrl);
      setLookup(failed);
      if (failed.status === 'failed' && failed.key && input.scope !== 'local') keyInput.current?.focus();
    } finally {
      if (flight.current === controller) flight.current = null;
    }
  }

  // 唯一会带凭据的目录请求。新建、复制和导入模板都没有原模板编号。
  function fetchManually() {
    if (version === undefined || !baseUrl.trim() || flight.current) return;
    const params = { baseUrl: baseUrl.trim(), expectedVersion: version, apiKey: secret.trim() || undefined };
    void load(template ? { ...params, scope: 'template', profileId } : { ...params, scope: 'chat' },
      localAddress(params.baseUrl) && !model.trim());
  }

  const change = (url: string, item?: ModelPreset) => {
    reset();
    if (baseUrl !== url) onSecret('');
    onAddress(url, item);
  };
  // 在新地址显示的同一帧完成聚焦，避免延迟切回地址框、截走用户对下一个字段的输入。
  function selectAddress() {
    addressInput.current?.focus();
    addressInput.current?.select();
  }
  useLayoutEffect(() => {
    if (focusCustom.current && preset === CUSTOM) selectAddress();
    focusCustom.current = false;
  }, [preset]);
  function selectPreset(item: ModelPreset) {
    if (item === CUSTOM) {
      if (preset !== CUSTOM) {
        const draft = customDraft.current;
        focusCustom.current = true;
        change(draft.baseUrl, { ...CUSTOM, model:draft.model });
      } else selectAddress();
      return;
    }
    if (item === preset && !legacy) return;
    if (preset === CUSTOM) customDraft.current = { baseUrl, model };
    setExpanded(false);
    change(item.baseUrl, item);
  }

  const keyError = lookup.status === 'failed' && lookup.key;
  const base = baseUrl.trim().replace(/\/(?:chat\/completions|models)\/?$/i, '');
  const ready = lookup.status === 'ready' ? lookup : undefined;
  const chosen = ready?.data.models.find(row => row.id === model);
  const pending = lookup.status === 'loading';
  const description = version === undefined ? '当前版本不支持获取列表，请手动填写模型名称。'
    : pending ? '正在读取模型列表…'
    : lookup.status === 'failed' ? lookup.message
    : ready && !ready.data.models.length ? '服务没有返回模型，请先加载模型或手动填写。'
    : chosen && !ready?.expanded ? [
      ready?.automatic ? '已填入唯一型号。' : '',
      chosen.cloud ? '此模型在云端运行，内容可能离开本机。' : '',
      chosen.embeddingOnly ? '此模型仅支持向量，请核对模板能力。' : '',
    ].join('') : '';
  const placeholder = saved ? template ? '已保存，留空继续用' : '这个地址已经有密钥，留空就继续用'
    : localAddress(baseUrl) ? '本机服务可以不填' : '填写对应服务的密钥';
  return <>
    <div className="preset-row connection-presets" role="group" aria-label="模型服务">
      {PRESETS.map(item => (
        <button type="button" key={item.id} className={item === preset ? 'preset active' : 'preset'}
          aria-pressed={item === preset} onKeyDown={singlePress} onClick={() => selectPreset(item)}>{item.label}</button>
      ))}
    </div>
    {!template && preset.hint && lookup.status === 'idle' && <Hint id="settings.preset" className="panel-description">{preset.hint}</Hint>}
    {!compact && <label>接口地址<input ref={addressInput} type={template || first ? 'url' : 'text'} required={template || first} maxLength={500} value={baseUrl}
      spellCheck={false} onChange={event => change(event.target.value)} /></label>}
    {base !== baseUrl.trim() && /^https?:\/\/[^/]+/i.test(base) && <p className="panel-description">
      请填写基础地址，应用会自行添加接口路径。{' '}
      <button type="button" className="text-button" onClick={() => { reset(); onAddress(base); }}>去掉末尾接口路径</button>
    </p>}
    <label>API 密钥<input ref={keyInput} data-modal-focus={focus === 'secret' || undefined}
      autoFocus={first && !saved && !localAddress(baseUrl)} required={first && !saved && !localAddress(baseUrl)}
      aria-invalid={issue?.field === 'secret' || keyError || undefined}
      aria-describedby={issue?.field === 'secret' ? messageId : keyError ? statusId : undefined}
      type="password" maxLength={500} autoComplete="off" value={secret}
      placeholder={placeholder} onChange={event => { reset(); onSecret(event.target.value); }} /></label>
    {issue?.field === 'secret' && <p className="error-text" role="status" id={messageId}>{issue.message}</p>}
    {compact ? <button type="button" className="text-button connection-details" onClick={() => setExpanded(true)}>
      {model} · 更改型号或地址
    </button> : <div className="catalog">
      <div className="catalog-tools">
        <label>模型名称<input ref={modelInput} data-modal-focus={focus === 'model' || undefined}
          aria-invalid={issue?.field === 'model' || undefined} aria-describedby={issue?.field === 'model' ? messageId : undefined}
          required={template || first} maxLength={200} value={model} spellCheck={false} placeholder="手动填写或从列表选择"
          onChange={event => {
            canFill.current = false;
            if (ready?.automatic) setLookup({ ...ready, automatic: false });
            onModel(event.target.value);
          }} /></label>
        <button type="button" className="button secondary" onClick={fetchManually} onKeyDown={singlePress}
          disabled={!baseUrl.trim() || version === undefined || pending} aria-describedby={statusId}>
          {pending ? '获取中…' : lookup.status === 'idle' ? '获取模型' : '重新获取'}
        </button>
      </div>
      {legacy && issue?.field !== 'model' && <p className="panel-description">正在使用旧型号 deepseek-chat。可点 DeepSeek 切换到预设型号。</p>}
      {issue?.field === 'model' && <p className="error-text" role="status" id={messageId}>{issue.message}</p>}
      <p id={statusId} aria-live="polite" className={lookup.status === 'failed' ? 'error-text' : 'panel-description'}>
        {description || '手动获取会使用此地址的密钥。只读列表，不发送对话。'}
      </p>
      {!!ready?.data.models.length && (ready.expanded
        ? <CatalogChoices catalog={ready.data} model={model} allowVectors={!!template && localAddress(baseUrl)}
          onChoose={id => {
            if (id) onModel(id);
            setLookup({ ...ready, expanded: false, automatic: false });
            modelInput.current?.focus();
          }} />
        : <button className="text-button catalog-reopen" type="button" onClick={() => setLookup({ ...ready, expanded: true })}>
          查看列表（{ready.data.models.length}）
        </button>)}
    </div>}
  </>;
}
