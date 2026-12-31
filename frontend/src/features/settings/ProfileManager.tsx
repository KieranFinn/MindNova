import { readEffect } from '../../shared/useRead';
import { TaskPanel } from './TaskAssignments';
import { selectChat, supportsChat } from './chatChoice';
import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  ApiError, assignModelTasks, errorText, getModelProfiles, getModelSettings, removeModelProfile, saveModelProfile, testModelProfile,
} from '../../shared/api';
import { CopyButton } from '../../shared/CopyButton';
import { Hint } from '../../shared/Hint';
import { realModelOnly } from '../../shared/shell';
import { modelChanged } from '../../shared/modelRevision';
import { CAPABILITIES, exportTemplate, profileFor, settingsFrom, templateOf } from '../../shared/profileTemplate';
import type {
  Capability, ConnectionCheck, ModelProfile, ModelProfiles, ModelSettings, ProfileTemplate,
} from '../../shared/types';
import { ImportTemplate, ProfileEditor, newProfile } from './ProfileEditor';

interface Props {
  settings: ModelSettings;
  view?: 'tasks' | 'templates';
  focusIntent: boolean;
  onManage: () => void;
  onSaved: (settings: ModelSettings) => void;
  onBack: () => void;
  tab: RefObject<HTMLButtonElement>;
}

type Page = { kind: 'list' | 'import' }
  | { kind: 'edit'; previous?: ModelProfile; value: ProfileTemplate }
  | { kind: 'remove' | 'test'; id: string };

export function ProfileManager({ settings, view, focusIntent, onManage, onSaved, onBack, tab }: Props) {
  const [state, setState] = useState<ModelProfiles>();
  const [page, setPage] = useState<Page>({ kind: 'list' });
  const [issue, setIssue] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const tasks = view === 'tasks';
  const stale = state && state.version !== settings.version;

  useEffect(() => readEffect(getModelProfiles, setState, () => setIssue('读不到模型模板，请重新打开设置')), []);
  useEffect(() => {
    if (view !== 'templates') return;
    tab.current?.focus({ preventScroll: true });
    tab.current?.scrollIntoView({ block: 'nearest' });
  }, [page.kind, view]);
  useEffect(() => { setNotice(''); }, [view]);

  function go(next: Page) {
    setNotice('');
    setIssue('');
    setPage(next);
  }
  const list = () => go({ kind: 'list' });

  async function save(work: () => Promise<ModelProfiles>, message: string) {
    if (busy || stale) return;
    setBusy(true);
    setIssue('');
    setNotice('');
    try {
      const updated = await work();
      const quick = await getModelSettings().catch(() => undefined);
      setState(updated);
      if (!tasks) list();
      onSaved(quick?.version === updated.version ? quick : settingsFrom(updated));
      modelChanged();
      setNotice(message);
    } catch (error) {
      setIssue(errorText(error, '保存失败，请重试'));
    } finally {
      setBusy(false);
    }
  }

  const chosen = 'id' in page ? state?.profiles.find((p) => p.id === page.id) : null;
  return (
    <section className="profile-manager" aria-busy={busy}>
      {issue && <p role="alert" className="error-text">{issue}</p>}
      {notice && <p role="status" className="result-ok">{notice}</p>}
      {!state && !issue && <p role="status" className="panel-description">正在读取模型…</p>}
      {state?.locked && <p className="warning-banner">{state.problem ?? '启动时已指定模型，当前只能查看设置。'}</p>}
      {stale && <p role="alert" className="error-text">配置已在其他位置更改，请返回模型管理重新加载。</p>}
      {state && <div hidden={!tasks}>
        <TaskPanel key={state.version} state={state} settings={settings} busy={busy || !!stale}
          focusIntent={tasks && focusIntent} onManage={onManage}
          onSave={(id, routes, source) => void save(() => assignModelTasks(state.version,id,routes,source), '任务分配已保存')} />
      </div>}
      <div hidden={view !== 'templates'}>
        <div className="profile-manager">
          <div className="profile-tools">
            <button ref={tab} type="button" className="text-button branch-button" disabled={busy}
              onClick={page.kind === 'list' ? onBack : list}>‹ {page.kind === 'list' ? '返回模型管理' : '返回模板'}</button>
          </div>
          {state && page.kind === 'list' && <>
            <Hint id="settings.profiles" className="panel-description">「用于对话」会同时切换跟随对话的任务。其他任务可单独分配。</Hint>
            <div className="profile-tools">
              <button type="button" className="button secondary" disabled={busy || state.locked || !!stale}
                onClick={() => go({ kind: 'import' })}>导入模板</button>
              <button type="button" className="button primary" disabled={busy || state.locked || !!stale}
                onClick={() => go({ kind: 'edit', value: newProfile() })}>新建模板</button>
            </div>
            {state.profiles.map((p) => {
              const active = state.defaultId === p.id;
              const selected = profileFor(state, 'chat')?.id === p.id;
              const mutable = !busy && !state.locked && !stale;
              const used = Object.values(state.tasks).includes(p.id);
              return (
                <article key={p.id} aria-label={p.name} className="profile-card">
                  <header>
                    <h3>{p.name}</h3>
                    {active && <span>默认</span>}
                    {selected && <span>当前对话</span>}
                    {!p.ready && <span className="error-text">缺少密钥</span>}
                  </header>
                  <p className="panel-description">{p.provider === 'fake' ? (realModelOnly ? '尚未连接模型' : '离线演示') : `${p.model} · ${p.baseUrl}`}</p>
                  {p.chatModel && <p className="panel-description">对话使用 {p.chatModel}，独立分配仍使用模板型号。</p>}
                  {p.provider !== 'fake' && <p className="profile-caps">
                    {p.capabilities.map((c) => <span key={c} className={p.verified.includes(c) ? 'result-ok' : ''}>
                      {CAPABILITIES[c]}{p.verified.includes(c) ? ' ✓' : ''}
                    </span>)}
                  </p>}
                  <div className="profile-actions">
                    {!selected && supportsChat(p) && <button type="button" className="text-button branch-button"
                      disabled={!mutable || !p.ready} onClick={() => void save(() => selectChat(state, p.id), '对话模型已切换')}>用于对话</button>}
                    <button type="button" className="text-button" disabled={!mutable}
                      onClick={() => go({ kind: 'edit', value: templateOf(p), previous: p })}>编辑</button>
                    {p.provider !== 'fake' && <button type="button" className="text-button" disabled={!mutable || !p.ready}
                      onClick={() => go({ kind: 'test', id: p.id })}>测试能力</button>}
                    <button type="button" className="text-button" disabled={!mutable}
                      onClick={() => go({ kind: 'edit', value: { ...templateOf(p), name: `${p.name.slice(0, 60)} 副本` } })}>复制</button>
                    <CopyButton text={() => exportTemplate(p)} label="复制 JSON" />
                    <button type="button" className="text-button" disabled={!mutable || active || used}
                      onClick={() => go({ kind: 'remove', id: p.id })}>删除</button>
                  </div>
                </article>
              );
            })}
          </>}
          {state && page.kind === 'edit' && <ProfileEditor version={state.version} value={page.value} previous={page.previous} busy={busy || !!stale} onCancel={list}
            onSave={(data, key) => void save(() => saveModelProfile(page.previous?.id ?? crypto.randomUUID(), state.version, data, key), '模板已保存')} />}
          {page.kind === 'import' && <ImportTemplate onCancel={list} onLoad={(value) => go({ kind: 'edit', value })} />}
          {state && page.kind === 'test' && chosen && <ProbePanel profile={chosen} state={state} onState={(next) => {
            setState(next);
            onSaved(settingsFrom(next));
          }} />}
          {state && page.kind === 'remove' && chosen && (
            <section>
              <h3>删除「{chosen.name}」？</h3>
              <p className="delete-impact">会删除这套连接和单独保存在其中的密钥。已有对话和其他模板不受影响。</p>
              <div className="modal-actions">
                <button type="button" className="button secondary" disabled={busy} onClick={list}>取消</button>
                <button type="button" className="button danger-button" disabled={busy}
                  onClick={() => void save(() => removeModelProfile(chosen.id, state.version), '模板已删除')}>确认删除</button>
              </div>
            </section>
          )}
        </div>
      </div>
    </section>
  );
}

function ProbePanel({ profile, state, onState }: {
  profile: ModelProfile;
  state: ModelProfiles;
  onState: (state: ModelProfiles) => void;
}) {
  const [running, setRunning] = useState<Capability>();
  const [result, setResult] = useState<Partial<Record<Capability, ConnectionCheck>>>({});
  const flight = useRef<AbortController | null>(null);
  useEffect(() => () => flight.current?.abort(), []);
  async function probe(cap: Capability) {
    if (flight.current) return;
    const controller = new AbortController();
    flight.current = controller;
    setRunning(cap);
    try {
      const checked = await testModelProfile(profile.id, state.version, cap, controller.signal);
      setResult((previous) => ({ ...previous, [cap]: checked }));
      if (checked.ok) {
        try {
          const next = await getModelProfiles(controller.signal);
          if (controller.signal.aborted) return;
          if (next.version !== checked.version) {
            setResult((previous) => ({ ...previous, [cap]: {
              ...checked, message: '刚才的模型测试通过，设置已在别处改动。请重新打开模板核对',
            } }));
          } else onState(next);
        } catch {
          if (!controller.signal.aborted) setResult((previous) => ({
            ...previous, [cap]: { ...checked, message: '测试已通过，刷新标记失败，请重新打开设置' },
          }));
        }
      }
    } catch (error) {
      const message = error instanceof ApiError && error.code === 'operation_cancelled' ? '已停止测试' : errorText(error, '测试失败');
      setResult((previous) => ({ ...previous, [cap]: { ok: false, message, latencyMs: null } }));
    } finally {
      flight.current = null;
      setRunning(undefined);
    }
  }
  return (
    <section className="profile-editor">
      <h3>测试「{profile.name}」</h3>
      <p className="panel-description">{profile.model} · {profile.baseUrl}</p>
      <p className="warning-banner">每次点击只调用一次，可能收费。只发送下方测试文字，不发送你的对话。对话输出上限 {Math.min(256, profile.outputLimit ?? 256)} token。</p>
      {profile.capabilities.map((cap) => {
        const answer = result[cap];
        const prompt = cap === 'embedding' ? '测试向量' : cap === 'structured' ? '只返回一个 JSON 对象 {"ok":true}' : '只回复两个字：正常';
        return (
          <div className="profile-test" key={cap}>
            <div>
              <strong>{CAPABILITIES[cap]}</strong>
              <p className="panel-description">{prompt}</p>
              {answer ? <p role="status" className={answer.ok ? 'result-ok' : 'error-text'}>
                {answer.message}{answer.latencyMs !== null && ` · ${answer.latencyMs} ms`}
              </p> : profile.verified.includes(cap) && <p className="result-ok">曾通过测试</p>}
            </div>
            {running === cap ?
              <button type="button" className="button secondary" onClick={() => flight.current?.abort()}>停止测试</button> :
              <button type="button" className="button secondary" disabled={!!running} onClick={() => void probe(cap)}>
                测试{CAPABILITIES[cap]}
              </button>}
          </div>
        );
      })}
    </section>
  );
}
