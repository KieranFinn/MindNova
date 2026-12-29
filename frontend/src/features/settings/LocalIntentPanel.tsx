import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { errorText, manageLocalIntent, readLocalIntent } from '../../shared/api';
import type { IntentVariant, LocalAction, LocalIntent, ModelSettings } from '../../shared/types';
import './localIntent.css';

type Props = {
  state: LocalIntent;
  minutes: number;
  open?: boolean;
  legacy: boolean;
  onSaved: Dispatch<SetStateAction<ModelSettings | null>>;
};
type FileState = LocalIntent['choices'][number];
const size = (bytes: number) => (bytes / 1e9).toFixed(2) + ' GB';
const stages = {
  idle: '按需加载', loading: '正在加载', running: '推理中', loaded: '已载入内存',
  downloading: '正在下载', verifying: '正在校验',
};

export function LocalIntentPanel({ state, onSaved, minutes, open, legacy }: Props) {
  const [expanded, setExpanded] = useState(!!open);
  const [confirm, setConfirm] = useState<IntentVariant>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const operation = useRef(false);
  const { target, selected, revision, choices, stage } = state;
  const active = choices.find(c => c.variant === (target ?? selected ?? 'Q4_K_M'))!;
  const ready = !state.invalid && selected && active.installed;
  const loaded = stage === 'loaded' || stage === 'loading' || stage === 'running';
  const pending = !!target;
  const percent = Math.min(100, Math.floor(active.partial / active.size * 100));
  const status = pending || ready ? stages[stage] : selected ? '等待模型' : choices.some(f => f.installed) ? '未启用' : '未下载';

  // 打开设置时重读内存状态。只有正在下载或使用引擎时才持续刷新。
  useEffect(() => {
    if (pending || busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    function check() {
      readLocalIntent(controller.signal).then(value => {
        if (controller.signal.aborted || operation.current) return;
        onSaved(old => old?.localIntent?.revision === revision && old && !old.localIntent?.target
          ? { ...old, localIntent: value } : old);
        if (expanded && ['loaded', 'loading', 'running'].includes(value.stage)) timer = setTimeout(check, 3000);
      }, () => undefined);
    }
    check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [busy, pending, revision, onSaved, expanded]);

  async function run(action: LocalAction, variant?: IntentVariant) {
    if (operation.current) return;
    operation.current = true;
    setConfirm(undefined);
    setError('');
    setBusy(true);
    try {
      const next = await manageLocalIntent(action, revision, variant);
      onSaved(old => old?.localIntent?.revision === revision && old ? { ...old, localIntent: next } : old);
    } catch (e) {
      setError(errorText(e, '无法修改本机模型。'));
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }

  function install(file: FileState, label?: string) {
    return <button type="button" className="text-button" disabled={busy || pending}
      onClick={() => void run(file.installed ? 'use' : 'install', file.variant)}>
      {file.installed ? '启用' : file.partial ? '继续下载' : label ?? '下载并启用'}
    </button>;
  }

  function remove(file: FileState) {
    if (!file.installed && !file.partial) return null;
    return <button type="button" className="text-button" disabled={busy || pending}
      aria-label={`删除 ${file.variant}${file.installed ? '' : ' 下载缓存'}`}
      onClick={() => setConfirm(file.variant)}>{file.installed ? '删除' : '清除缓存'}</button>;
  }

  return <section className="local-intent" aria-label="本机模型" aria-busy={busy}>
    <div className="local-intent-line local-intent-heading">
      <h3>本机模型</h3><span className="local-intent-info">{status}{stage === 'downloading' && ' · ' + percent + '%'}</span>
      {stage === 'downloading' && <button type="button" className="text-button" disabled={busy} onClick={() => void run('pause')}>暂停</button>}
      <button type="button" className="text-button" aria-expanded={expanded} onClick={() => {
        setExpanded(!expanded); setConfirm(undefined);
      }}>{expanded ? '收起' : '管理'}</button>
    </div>
    <p>Qwen3.5-2B{selected && ' · ' + selected}{pending && ' → ' + target}</p>
    {stage === 'downloading' && <progress max={active.size} value={active.partial} aria-label="本机模型下载进度" />}
    {expanded && <div className="local-intent-body">
      {loaded && state.usage && <p className="local-intent-metrics">
        上次推理 {(state.usage.elapsedMs / 1000).toFixed(2)} 秒 · 推理进程内存峰值 {size(state.usage.peakFootprint)}
        <br />首个词元 {(state.usage.firstMs / 1000).toFixed(2)} 秒 · 后续生成 {((state.usage.elapsedMs - state.usage.firstMs) / 1000).toFixed(2)} 秒
        <br />最近一次启动 {(state.usage.startupMs / 1000).toFixed(2)} 秒，模型驻留时无需重复加载
        <br />输入 {state.usage.inputTokens.toLocaleString()} · 输出 {state.usage.outputTokens.toLocaleString()} Token
        {!!state.usage.reusedTokens && <> · 已预读 {state.usage.reusedTokens.toLocaleString()} Token</>}
        {state.usage.allocated && state.usage.capacity && <><br />本次窗口 {state.usage.allocated / 1024}K · 上限 {state.usage.capacity / 1024}K · Q8 缓存</>}
      </p>}
      <p>Metal 加速，空闲约 {minutes} 分钟自动释放。模型单独保存在本机，更新应用时保留。
        {choices.some(file => !file.installed) && '模型从 Hugging Face 下载。'}缺少文件时，本机任务暂停。</p>
      {!selected && legacy && <p>首次启用后，意图识别优先使用本机模型。可在「任务分配」中更改。</p>}
      {choices.map(file => <div key={file.variant} className="local-intent-line">
        <span>{file.variant}{file.variant === 'Q4_K_M' ? ' · 推荐' : ' · 较小'}</span>
        <span className="local-intent-info">{size(file.size)}</span>
        {target === file.variant ? <span>{stages[stage]}</span>
          : !state.invalid && file.variant === selected && file.installed ? <strong>使用中</strong>
          : install(file, selected && file.variant !== selected ? '下载并切换' : '下载并启用')}
        {remove(file)}
      </div>)}
      {loaded && <div className="local-intent-line">
        <button type="button" className="text-button" disabled={busy || pending} onClick={() => void run('unload')}>释放内存</button>
      </div>}
      {confirm && <div className="local-intent-confirm">
        仅删除 {confirm} 模型和下载缓存。{confirm === selected && '使用它的本机任务将暂停。'}对话不受影响。
        <div className="local-intent-line">
          <button type="button" className="text-button" onClick={() => setConfirm(undefined)}>取消</button>
          <button type="button" className="text-button" disabled={busy || pending}
            onClick={() => void run('remove', confirm)}>确认删除</button>
        </div>
      </div>}
    </div>}
    {(state.problem || error) && <div role="alert">{error || state.problem}</div>}
  </section>;
}
