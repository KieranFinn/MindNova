import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { isComposingKey, isSubmitKey } from '../../shared/keyboard';
import type { ListedModel, ModelCatalog } from '../../shared/types';

function details(item: ListedModel) {
  const bytes = item.sizeBytes;
  const size = bytes && (bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + ' GB' : Math.ceil(bytes / 1e6) + ' MB');
  return [item.parameters, item.quantization, size, item.contextWindow && item.contextWindow.toLocaleString() + ' token']
    .filter(Boolean).join(' · ');
}

interface Props {
  catalog: ModelCatalog;
  model: string;
  allowVectors: boolean;
  onChoose: (id?: string) => void;
}

/** 搜索词和手填型号分开。键盘确认只把选中项写回输入框，不会提交整个表单。 */
export function CatalogChoices({ catalog, model, allowVectors, onChoose }: Props) {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(-1);
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const match = query.trim().toLowerCase();
  const matches = catalog.models.filter(row => row.id.toLowerCase().includes(match));
  const rows = matches.slice(0, 80);
  const usable = (row: ListedModel) => !row.embeddingOnly || (allowVectors && !row.cloud);

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (isComposingKey(event.nativeEvent)) return;
    const key = event.key;
    if (key === 'Escape') {
      event.preventDefault();
      onChoose();
    } else if (isSubmitKey(event.nativeEvent)) {
      event.preventDefault();
      const item = rows[cursor] ?? rows.find(usable);
      if (item && usable(item)) onChoose(item.id);
    } else if (key === 'ArrowUp' || key === 'ArrowDown') {
      event.preventDefault();
      const delta = key === 'ArrowDown' ? 1 : -1;
      let index = cursor === -1 && delta < 0 ? rows.length : cursor;
      for (let i = 0; i < rows.length; i++) {
        index = (index + delta + rows.length) % rows.length;
        if (!usable(rows[index])) continue;
        setCursor(index);
        list.current?.children[index]?.scrollIntoView({ block: 'nearest' });
        break;
      }
    }
  }

  return <section className="catalog-choices" aria-label="可用模型">
    <div className="catalog-tools">
      <input type="search" role="combobox" aria-label="搜索模型" placeholder="搜索模型" autoComplete="off"
        aria-autocomplete="list" aria-controls={listId} aria-expanded={true}
        aria-activedescendant={cursor < 0 ? undefined : listId + '-' + cursor} spellCheck={false}
        value={query} onChange={event => {
          setQuery(event.target.value);
          setCursor(-1);
          if (list.current) list.current.scrollTop = 0;
        }} onKeyDown={navigate} />
      <button type="button" className="text-button" onClick={() => onChoose()}>收起列表</button>
    </div>
    <p aria-live="polite" className="panel-description">
      {matches.length ? matches.length + ' 个模型' : '没有匹配项，可直接填写模型名称。'}
      {matches.length > rows.length && '，只显示前 80 个，可继续搜索。'}
      {catalog.partial && ' 服务只返回了部分可用型号。'}
    </p>
    <div className="catalog-options" ref={list} id={listId} role="listbox" aria-label="模型列表">
      {rows.map((item, i) => {
        const info = details(item);
        return <button type="button" role="option" tabIndex={-1} key={item.id} id={listId + '-' + i}
          aria-selected={item.id === model} disabled={!usable(item)} data-current={i === cursor || undefined}
          onClick={() => onChoose(item.id)}>
          <span className="catalog-name">{item.id}</span>
          {item.cloud && <span className="catalog-caution">云端 · 内容可能离开本机</span>}
          {item.embeddingOnly && <span>{usable(item) ? '仅向量 · 请核对模板能力' : '仅向量 · 不支持对话'}</span>}
          {info && <span>{info}</span>}
        </button>;
      })}
    </div>
  </section>;
}
