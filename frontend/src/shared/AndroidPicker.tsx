import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { Modal } from './Modal';
import { isComposingKey } from './keyboard';
import './androidPicker.css';

type Field = HTMLSelectElement | HTMLInputElement;

function pickerField(target: EventTarget | null): Field | null {
  if (target instanceof HTMLSelectElement && !target.multiple && target.size <= 1) return target;
  if (target instanceof HTMLInputElement && target.type === 'color') return target;
  return null;
}

function title(field: Field) {
  const explicit = field.getAttribute('aria-label') || field.title;
  if (explicit) return explicit;
  const label = field.labels?.[0]?.cloneNode(true) as HTMLElement | undefined;
  label?.querySelectorAll('select, input, button, svg, small').forEach(child => child.remove());
  return label?.textContent?.trim() || '选择选项';
}

/** 只有 WebView 主文档使用。保留原控件、关联标签及其业务监听，阻止系统接管弹层。 */
export function AndroidPicker({ shell }: { shell: RefObject<HTMLDivElement> }) {
  const [field, open] = useState<Field | null>(null);
  const close = useCallback(() => open(null), []);
  useEffect(() => {
    const root = shell.current;
    if (!root) return;
    function activate(event: MouseEvent | globalThis.KeyboardEvent) {
      const target = pickerField(event.target);
      if (!target || target.matches(':disabled') || event.defaultPrevented) return;
      if (event instanceof MouseEvent) {
        if (event.button !== 0) return;
      } else if (isComposingKey(event) || event.ctrlKey || event.metaKey ||
        !['Enter', ' ', 'ArrowDown', 'ArrowUp', 'F4'].includes(event.key)) return;
      // Chromium 鼠标按下就尝试显示原生列表。等完整点击再打开，手指滑动时不拦截。
      event.preventDefault();
      if (event.type === 'mousedown') return;
      event.stopPropagation();
      target.focus({ preventScroll: true });
      open(target);
    }
    root.addEventListener('mousedown', activate, true);
    root.addEventListener('click', activate, true);
    root.addEventListener('keydown', activate, true);
    return () => {
      root.removeEventListener('mousedown', activate, true);
      root.removeEventListener('click', activate, true);
      root.removeEventListener('keydown', activate, true);
    };
  }, [shell]);

  if (!field) return null;
  const label = title(field);
  function choose(value: string) {
    close();
    if (!field?.isConnected || field.matches(':disabled') || field.value === value) return;
    if (field instanceof HTMLSelectElement) field.value = value;
    else {
      // 走原生 setter，React 的受控颜色输入才能收到一次真实的值变化。
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    }
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }
  return <Modal title={label} onClose={close}>
    {field instanceof HTMLSelectElement
      ? <Options field={field} label={label} choose={choose} close={close}/>
      : <Color value={field.value} choose={choose}/>}
  </Modal>;
}

function Options({ field, label, choose, close }: {
  field: HTMLSelectElement; label: string; choose: (value: string) => void; close: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const rows = Array.from(field.options).filter(o => !o.closest('option[hidden],optgroup[hidden]'));
  const current = rows.find(o => o.selected && !o.matches(':disabled')) ?? rows.find(o => !o.matches(':disabled'));
  useLayoutEffect(() => {
    // 当前项可能位于很长的模型或节点列表中。只滚动面板内部，不滚动来源页面。
    const list = ref.current;
    const selected = list?.querySelector<HTMLElement>('[data-modal-focus]');
    if (list && selected) list.scrollTop = selected.offsetTop - (list.clientHeight - selected.offsetHeight) / 2;
    const observer = new MutationObserver(close);
    observer.observe(field, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['disabled','hidden','label','value'] });
    return () => observer.disconnect();
  }, [field, current, close]);
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
    const index = items.indexOf(event.target as HTMLButtonElement);
    const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: items.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items[Math.max(0, Math.min(items.length - 1, next))]?.focus();
  }
  return <div ref={ref} className="phone-picker" role="listbox" aria-label={label} onKeyDown={navigate}>
    {rows.map((option, i) => {
      const group = option.closest('optgroup');
      const heading = group && group !== rows[i - 1]?.parentElement;
      const value = option.value;
      return <div key={option.index} role="presentation">
        {heading && <h3>{group.label}</h3>}
        <button type="button" role="option" aria-selected={option.selected}
          aria-label={group ? group.label + ' · ' + option.label : undefined}
          tabIndex={option === current ? 0 : -1} data-modal-focus={option === current || undefined}
          disabled={option.matches(':disabled')}
          onClick={() => {
            if (option.closest('select') !== field || option.value !== value || option.matches(':disabled')) close();
            else choose(value);
          }}>
          <span>{option.label}</span>
          {option.selected && <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 12l4 4L19 6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>}
        </button>
      </div>;
    })}
  </div>;
}

function Color({ value, choose }: { value: string; choose: (color: string) => void }) {
  const [draft, setDraft] = useState(value);
  const valid = /^#?[0-9a-f]{6}$/i.test(draft);
  const hex = valid ? '#' + draft.replace('#', '').toLowerCase() : value;
  const channels = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  return <div className="phone-picker phone-color">
    <label><span style={{ background: hex }} aria-hidden="true"/>
      <input aria-label="十六进制颜色" value={draft} maxLength={7} autoComplete="off" spellCheck={false}
        aria-invalid={!valid} onChange={e => setDraft(e.currentTarget.value.trim())}/></label>
    {['红','绿','蓝'].map((name, i) => <label key={name}>{name}
      <input type="range" aria-label={name} min="0" max="255" value={channels[i]} onChange={e => {
        const n = e.currentTarget.valueAsNumber;
        setDraft('#' + channels.map((v, j) => (i === j ? n : v).toString(16).padStart(2, '0')).join(''));
      }}/><output>{channels[i]}</output></label>)}
    <button type="button" className="button primary" disabled={!valid} onClick={() => choose(hex)}>完成</button>
  </div>;
}
