import { Hint } from '../../shared/Hint';
import { localAddress } from '../../shared/profileTemplate';
import { onPhone } from '../../shared/shell';
import { PRESETS, type ModelPreset } from './presets';

interface Fields {
  baseUrl: string; model: string; secret: string; saved: boolean; template?: boolean;
  onAddress: (url: string, preset?: ModelPreset) => void;
  onSecret: (value: string) => void;
  onModel: (value: string) => void;
}

/** 快速设置和模板共用这一处地址切换。只有地址没变时才允许保留刚输入的密钥。 */
export function ConnectionFields({ baseUrl, model, secret, saved, template, onAddress, onSecret, onModel }: Fields) {
  const preset = PRESETS.find(item => item.baseUrl === baseUrl);
  const change = (url: string, item?: ModelPreset) => {
    if (baseUrl !== url) onSecret('');
    onAddress(url, item);
  };
  const placeholder = saved ? template ? '已保存，留空继续用' : '这个地址已经有密钥，留空就继续用'
    : localAddress(baseUrl) ? '本机服务可以不填' : '填写对应服务的密钥';
  return <>
    <div className="preset-row">
      {PRESETS.filter(item => !onPhone || item.id !== 'ollama').map(item => (
        <button type="button" key={item.id} className={item === preset ? 'preset active' : 'preset'}
          aria-pressed={item === preset} onClick={() => change(item.baseUrl, item)}>{item.label}</button>
      ))}
    </div>
    {!template && preset && <Hint id="settings.preset" className="panel-description">{preset.hint}</Hint>}
    <label>接口地址<input type={template ? 'url' : 'text'} required={template} maxLength={500} value={baseUrl}
      spellCheck={false} onChange={event => change(event.target.value)} /></label>
    <div className={template ? 'profile-columns' : 'field-group'}>
      <label>模型名称<input required={template} maxLength={200} value={model} spellCheck={false}
        onChange={event => onModel(event.target.value)} /></label>
      <label>API 密钥<input type="password" maxLength={500} autoComplete="off" value={secret}
        placeholder={placeholder} onChange={event => onSecret(event.target.value)} /></label>
    </div>
  </>;
}
