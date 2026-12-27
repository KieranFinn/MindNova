import { useState } from 'react';
import { Hint } from '../../shared/Hint';
import { CAPABILITIES, localAddress, originOf, readTemplate, exportTemplate } from '../../shared/profileTemplate';
import { onPhone } from '../../shared/shell';
import type { Capability, ModelProfile, ProfileTemplate } from '../../shared/types';
import { PRESETS, type ModelPreset } from './presets';

interface EditorProps {
  value: ProfileTemplate;
  previous?: ModelProfile;
  busy: boolean;
  onCancel: () => void;
  onSave: (value: ProfileTemplate, key: string | null) => void;
}

const defaults: Capability[] = ['chat', 'stream', 'structured'];

export function newProfile(): ProfileTemplate {
  return {
    name: '', provider: 'openai', model: PRESETS[0].model, baseUrl: PRESETS[0].baseUrl,
    inputBudget: null, outputLimit: null, capabilities: [...defaults],
  };
}

/** 密钥只属于本次编辑的地址。复制、导入和切换服务时都清空输入框。 */
export function ProfileEditor({ value, previous, busy, onCancel, onSave }: EditorProps) {
  const [draft, setDraft] = useState(value);
  const [key, setKey] = useState('');
  const [invalid, setInvalid] = useState('');
  const local = localAddress(draft.baseUrl);
  const hasKey = previous?.hasKey && originOf(previous.baseUrl) === originOf(draft.baseUrl);
  const preset = PRESETS.find((p) => p.baseUrl === draft.baseUrl);
  const patch = (change: Partial<ProfileTemplate>) => {
    setInvalid('');
    setDraft((old) => ({ ...old, ...change }));
  };

  function address(baseUrl: string, item?: ModelPreset) {
    if (draft.baseUrl !== baseUrl) setKey('');
    const capabilities = draft.capabilities.filter((c) => c !== 'embedding' || localAddress(baseUrl));
    patch({
      baseUrl, capabilities: capabilities.length ? capabilities : [...defaults],
      ...(item && { model: item.model, name: draft.name === preset?.label || !draft.name ? item.label : draft.name }),
    });
  }

  function toggle(cap: Capability, active: boolean) {
    let next = active ? [...draft.capabilities, cap] : draft.capabilities.filter((c) => c !== cap);
    if (cap === 'chat' && !active) next = next.filter((c) => c === 'embedding');
    if (active && (cap === 'stream' || cap === 'structured') && !next.includes('chat')) next.push('chat');
    patch({ capabilities: next });
  }

  const real = draft.provider === 'openai';
  return (
    <form className="profile-editor" onSubmit={(event) => {
      event.preventDefault();
      if (busy) return;
      try {
        const cleaned = readTemplate(exportTemplate(draft));
        onSave(cleaned, key.trim() || null);
      } catch {
        setInvalid('请检查名称、地址、数字范围和模型能力。地址应为不带参数的 http 或 https 网址。');
      }
    }}>
      <h3>{previous ? '编辑模板' : '新建模板'}</h3>
      <fieldset className="field-group" disabled={busy}>
        <div className="profile-columns">
          <label>模板名称<input required maxLength={64} value={draft.name} placeholder="为这套连接起个名字"
            onChange={(event) => patch({ name: event.target.value })} /></label>
          <label>协议<select value={draft.provider} onChange={(event) => {
            setKey('');
            const provider = event.target.value === 'fake' ? 'fake' : 'openai';
            patch({ provider, capabilities: [...defaults], ...(provider === 'openai' && !draft.baseUrl && {
              model: PRESETS[0].model, baseUrl: PRESETS[0].baseUrl,
            }) });
          }}>
            <option value="openai">OpenAI 兼容</option>
            <option value="fake">离线演示</option>
          </select></label>
        </div>
        {real && <>
          <div className="preset-row">
            {PRESETS.filter((item) => !onPhone || item.id !== 'ollama').map((item) => (
              <button type="button" key={item.id} className={`preset ${item === preset ? 'active' : ''}`}
                onClick={() => address(item.baseUrl, item)}>{item.label}</button>
            ))}
          </div>
          <label>接口地址<input required type="url" maxLength={500} value={draft.baseUrl} spellCheck={false}
            onChange={(event) => address(event.target.value)} /></label>
          <div className="profile-columns">
            <label>模型名称<input required maxLength={200} value={draft.model} spellCheck={false}
              onChange={(event) => patch({ model: event.target.value })} /></label>
            <label>API 密钥<input type="password" maxLength={500} value={key} autoComplete="off"
              placeholder={hasKey ? '已保存，留空继续用' : local ? '本机可以不填' : '填写对应服务的密钥'}
              onChange={(event) => setKey(event.target.value)} /></label>
          </div>
        </>}
        <div className="profile-columns">
          <label>输入预算（token）<input type="number" inputMode="numeric" min={128} max={2000000}
            value={draft.inputBudget ?? ''} placeholder="沿用应用预算"
            onChange={(event) => patch({ inputBudget: event.target.value ? Number(event.target.value) : null })} /></label>
          <label>输出上限（token）<input type="number" inputMode="numeric" min={1} max={2000000}
            value={draft.outputLimit ?? ''} placeholder="沿用模型设置"
            onChange={(event) => patch({ outputLimit: event.target.value ? Number(event.target.value) : null })} /></label>
        </div>
        <Hint id="settings.limits" className="panel-description">按模型的上下文窗口填写，给回答留出空间。输入量为估算值。</Hint>
      </fieldset>
      {real && <>
        <fieldset className="choice-group" disabled={busy}>
          <legend>启用的能力</legend>
          {(Object.keys(CAPABILITIES) as Capability[]).map((cap) => (
            <label key={cap} className="choice">
              <input type="checkbox" checked={draft.capabilities.includes(cap)} disabled={cap === 'embedding' && !local}
                onChange={(event) => toggle(cap, event.target.checked)} />
              {CAPABILITIES[cap]}
            </label>
          ))}
        </fieldset>
        <Hint id="settings.capabilities" className="panel-description">勾选表示准备使用，保存后可逐项测试。向量只支持本机服务。</Hint>
        <p className="panel-description">
          仅保存不调用模型。使用时，材料将交给上面的地址，服务商可能收费。密钥只存本机，复制模板时不会带出。
        </p>
      </>}
      {invalid && <p role="alert" className="error-text">{invalid}</p>}
      <div className="modal-actions">
        <button type="button" className="button secondary" disabled={busy} onClick={onCancel}>取消</button>
        <button className="button primary" disabled={busy || !draft.capabilities.length}>{busy ? '保存中…' : '保存模板'}</button>
      </div>
    </form>
  );
}

export function ImportTemplate({ onLoad, onCancel }: { onLoad: (profile: ProfileTemplate) => void; onCancel: () => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  return (
    <section className="profile-editor">
      <h3>导入模板</h3>
      <Hint id="settings.import" className="panel-description">从另一套模板复制 JSON 后粘贴到这里。可以在保存前改名和检查地址。</Hint>
      <p className="panel-description">请勿粘贴包含密钥的内容。导入不连接任何服务。</p>
      <textarea aria-label="模板 JSON" value={text} rows={8} maxLength={8192} spellCheck={false}
        onChange={(event) => { setText(event.target.value); setError(''); }} />
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="modal-actions">
        <button type="button" className="button secondary" onClick={onCancel}>取消</button>
        <button type="button" className="button primary" disabled={!text.trim()} onClick={() => {
          try { onLoad(readTemplate(text)); } catch (reason) {
            setError(reason instanceof Error ? reason.message : '模板格式不正确');
          }
        }}>检查并编辑</button>
      </div>
    </section>
  );
}
