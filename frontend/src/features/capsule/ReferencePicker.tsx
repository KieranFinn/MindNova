import { useEffect, useState } from 'react';
import { errorText, estimateContext, previewReferences } from '../../shared/api';
import { Hint, useTip } from '../../shared/Hint';
import { Linger } from '../../shared/Linger';
import { Modal } from '../../shared/Modal';
import { useModelRevision } from '../../shared/modelRevision';
import { Thinking } from '../../shared/Thinking';
import type { ContextEstimate, FigureIntent, ReferenceChoice, ReferencePreview, Region } from '../../shared/types';
import { describeLoad } from '../conversation/receipt';

interface Retry {
  intent?: FigureIntent;
  requestId: string;
  ids: string[];
  onConfirm: (choice: ReferenceChoice) => void;
}

interface Picker {
  intent?: FigureIntent;
  nodeId: string;
  question: string;
  starting: boolean;
  previous?: string;
  retry?: Retry;
}

interface PickerProps extends Picker {
  regions: Region[];
  onClose: () => void;
  onConfirm: (choice: ReferenceChoice) => void;
}

/** 只展示本机匹配出的知识卡，确认之前不会把任何资料交给模型。 */
function ReferencePicker({ nodeId, question, regions, starting, previous, retry, intent, onClose, onConfirm }: PickerProps) {
  const [regionId, setRegionId] = useState(previous ?? '');
  const [preview, setPreview] = useState<ReferencePreview>();
  const [picked, setPicked] = useState<string[]>([]);
  const [load, setLoad] = useState<ContextEstimate>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const model = useModelRevision();

  useEffect(() => {
    setPreview(undefined);
    setPicked([]);
    setError('');
    if (!regionId) return;
    const controller = new AbortController();
    previewReferences(nodeId, regionId, question, starting, controller.signal).then(
      (value) => { if (!controller.signal.aborted) setPreview(value); },
      (cause) => { if (!controller.signal.aborted) setError(errorText(cause, '无法读取知识卡')); },
    );
    return () => controller.abort();
  }, [nodeId, regionId, question, starting, model, refresh]);

  useEffect(() => {
    setLoad(undefined);
    if (!preview || !picked.length) return;
    const controller = new AbortController();
    const refs = { referenceDraftId: preview.draftId, selectedIds: picked };
    estimateContext(nodeId, question, controller.signal, refs, starting, retry?.requestId, intent).then(
      (value) => { if (!controller.signal.aborted) setLoad(value); },
      (cause) => { if (!controller.signal.aborted) setError(errorText(cause, '无法核对参考资料，请重新选择')); },
    );
    return () => controller.abort();
  }, [nodeId, question, starting, preview, picked, retry, intent]);

  function toggle(id: string) {
    setLoad(undefined);
    setError('');
    setPicked((list) => list.includes(id) ? list.filter((item) => item !== id) : [...list, id]);
  }
  const ready = preview && load && !error && !load.missing && picked.length && (!retry || retry.ids.length === picked.length);
  const confirm = () => {
    if (!preview || !ready) return;
    onConfirm({ nodeId, regionId, question, regionName: preview.regionName, referenceDraftId: preview.draftId, selectedIds: picked });
  };
  return (
    <Modal title={retry ? '重新确认本次参考' : '参考研究区域'} onClose={onClose}>
      <div className="reference-picker">
        <p className="reference-question">{question}</p>
        {retry
          ? <p>上次用了 {retry.ids.length} 张参考卡。请重新勾选相同的卡，再生成一次回答。需要更换资料时，请另发一问。</p>
          : <Hint id="capsule.references" className="panel-description">只在所选区域的知识卡里查找。最多勾选 3 张，下一问自动关闭。</Hint>}
        <label className="reference-region">
          研究区域
          <select aria-label="本次参考的研究区域" value={regionId} onChange={(event) => {
            if (event.target.value === regionId) return;
            setPreview(undefined);
            setRegionId(event.target.value);
          }}>
            <option value="">选择一个区域</option>
            {regions.map((region) => <option key={region.id} value={region.id}>{region.name}</option>)}
          </select>
        </label>
        {!regions.length && <p className="muted">还没有可参考的区域。</p>}
        {regionId && !preview && !error && <Thinking label="正在本机查找知识卡…" />}
        {preview && (
          <>
            {preview.items.length ? (
              <fieldset className="reference-options">
                <legend>本轮参考 · 已选 {picked.length} / 3</legend>
                {preview.items.map((item) => {
                  const checked = picked.includes(item.id);
                  const locked = !checked && (picked.length >= 3 || Boolean(retry && !retry.ids.includes(item.id)));
                  return (
                    <label key={item.id} className={checked ? 'chosen' : ''}>
                      <input type="checkbox" checked={checked} disabled={locked} onChange={() => toggle(item.id)} />
                      <span><strong>{item.nodeTitle}</strong>{item.content}</span>
                    </label>
                  );
                })}
              </fieldset>
            ) : <p className="muted">没有找到与这次问题匹配的知识卡。</p>}
            {retry && retry.ids.some((id) => !preview.items.some((item) => item.id === id)) && (
              <p className="warning-banner">上次的卡片未在此区域找到，请换一个区域。若卡片已删除，可关闭后另发一问。</p>
            )}
            <p className={preview.remote ? 'warning-banner' : 'panel-description'}>
              本轮使用模板「{preview.profileName}」。
              {preview.remote
                ? `发送时，勾选的卡片、来源名称和问题会发往 ${preview.recipient}，可能产生费用。`
                : `${preview.recipient}会在本机处理勾选的卡片和问题。`}
              回答可能引用这些资料，并保留在之后的对话里。
            </p>
            {picked.length > 0 && !error && (
              <p role="status" className={load?.missing ? 'error-text' : 'muted'}>{load ? describeLoad(load) : '正在核对预算…'}</p>
            )}
          </>
        )}
        {error && <div className="inline-error" role="alert"><span>{error}</span>
          <button type="button" onClick={() => setRefresh((v) => v + 1)}>重新查找</button>
        </div>}
      </div>
      <div className="modal-actions">
        <button type="button" className="button secondary" onClick={onClose}>取消</button>
        <button type="button" className="button primary" disabled={!ready} onClick={confirm}>
          {retry ? '确认并重新生成' : '仅用于这一问'}
        </button>
      </div>
    </Modal>
  );
}

/** 选择留在当前输入框内。改过问题或模型，不可默认沿用，也不可擅自剔除后发送。 */
export function useReferencePicker(regions: Region[], text: string, nodeId?: string) {
  const [chosen, setChosen] = useState<{ value: ReferenceChoice; model: number }>();
  const [picker, setPicker] = useState<Picker>();
  const model = useModelRevision();
  const tip = useTip();
  const question = text.trim();
  const value = chosen?.value;
  const stale = Boolean(value && (value.question !== question || chosen?.model !== model
    || !regions.some((region) => region.id === value.regionId && region.name === value.regionName)));
  const clear = () => setChosen(undefined);

  useEffect(() => {
    setChosen(undefined);
    setPicker(undefined);
  }, [nodeId]);

  const open = (prompt: string, retry?: Retry, intent?: FigureIntent) => setPicker({
    intent: retry?.intent ?? intent ?? { figures: 'off' as const },
    question: prompt, nodeId: nodeId ?? value?.nodeId ?? crypto.randomUUID(),
    starting: !nodeId, previous: !retry ? value?.regionId : undefined, retry,
  });
  const ready = (intent?: FigureIntent) => {
    if (!stale) return true;
    if (question) open(question, undefined, intent);
    return false;
  };
  const trigger = (intent?: FigureIntent) => (regions.length > 0 || value) && (
    <span className={nodeId ? 'reference-control' : 'reference-control compact'}>
      <button
        type="button" className={value ? 'citation' : 'text-button'}
        aria-label={value ? '重新选择参考资料' : nodeId ? '参考研究区域' : '新胶囊参考研究区域'}
        title={question ? value?.regionName : tip('写好问题后，选择本次参考的知识卡')}
        disabled={!question} onClick={() => open(question, undefined, intent)}
      >
        {stale ? '重新选卡' : value
          ? nodeId ? `参考「${value.regionName}」· ${value.selectedIds.length} 张` : `参考 ${value.selectedIds.length} 张`
          : nodeId ? '参考研究区域' : '参考区域'}
      </button>
      {value && <button type="button" className="text-button" aria-label="取消本次参考" onClick={clear}>×</button>}
    </span>
  );
  const dialog = <Linger>{picker && (
    <ReferencePicker
      {...picker} regions={regions} onClose={() => setPicker(undefined)}
      onConfirm={(choice) => {
        if (picker.retry) picker.retry.onConfirm(choice);
        else setChosen({ value: choice, model });
        setPicker(undefined);
      }}
    />
  )}</Linger>;
  return { trigger, dialog, ready, open, clear, selected: stale ? undefined : value };
}
