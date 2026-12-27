import { useEffect, useRef, useState } from 'react';
import {
  ApiError, assignModelTasks, errorText, getModelProfiles, getModelSettings, removeModelProfile, saveModelProfile, testModelProfile,
} from '../../shared/api';
import { CopyButton } from '../../shared/CopyButton';
import { Hint } from '../../shared/Hint';
import { modelChanged } from '../../shared/modelRevision';
import { CAPABILITIES, TASKS, exportTemplate, profileFor, required, settingsFrom, templateOf } from '../../shared/profileTemplate';
import type {
  Capability, ConnectionCheck, ModelProfile, ModelProfiles, ModelSettings, ModelTask, ProfileTemplate, TaskAssignments,
} from '../../shared/types';
import { ImportTemplate, ProfileEditor, newProfile } from './ProfileEditor';

interface Props {
  onSaved: (settings: ModelSettings) => void;
  onBack: () => void;
}

type Page = { kind: 'list' | 'tasks' | 'import' }
  | { kind: 'edit'; previous?: ModelProfile; value: ProfileTemplate }
  | { kind: 'remove' | 'test'; id: string };

export function ProfileManager({ onSaved, onBack }: Props) {
  const [state, setState] = useState<ModelProfiles>();
  const [page, setPage] = useState<Page>({ kind: 'list' });
  const [issue, setIssue] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const tab = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    getModelProfiles(controller.signal).then(
      (data) => { if (!controller.signal.aborted) setState(data); },
      () => { if (!controller.signal.aborted) setIssue('读不到模型模板，请重新打开设置'); },
    );
    return () => controller.abort();
  }, []);
  useEffect(() => {
    tab.current?.focus({ preventScroll: true });
    tab.current?.scrollIntoView({ block: 'nearest' });
  }, [page.kind]);

  function go(next: Page) {
    setNotice('');
    setIssue('');
    setPage(next);
  }
  const list = () => go({ kind: 'list' });

  async function save(work: () => Promise<ModelProfiles>, message: string) {
    if (busy) return;
    setBusy(true);
    setIssue('');
    setNotice('');
    try {
      const updated = await work();
      setState(updated);
      list();
      modelChanged();
      const quick = await getModelSettings().catch(() => undefined);
      onSaved(quick?.version === updated.version ? quick : settingsFrom(updated));
      setNotice(message);
    } catch (error) {
      setIssue(errorText(error, '保存失败，请重试'));
    } finally {
      setBusy(false);
    }
  }

  const chosen = 'id' in page ? state?.profiles.find((p) => p.id === page.id) : null;
  const hub = page.kind === 'list' || page.kind === 'tasks';
  return (
    <section className="profile-manager" aria-busy={busy}>
      <div className="profile-tools">
        <button ref={tab} type="button" className="text-button branch-button" disabled={busy}
          onClick={hub ? onBack : list}>‹ {hub ? '返回设置' : '返回模板'}</button>
        {hub && <div className="profile-tabs">
          <button type="button" disabled={busy} aria-pressed={page.kind === 'list'} onClick={list}>模型模板</button>
          <button type="button" disabled={busy} aria-pressed={page.kind === 'tasks'} onClick={() => go({ kind: 'tasks' })}>任务分配</button>
        </div>}
      </div>
      {issue && <p role="alert" className="error-text">{issue}</p>}
      {notice && <p role="status" className="result-ok">{notice}</p>}
      {!state && !issue && <p role="status" className="panel-description">正在读取模板…</p>}
      {state?.locked && <p className="warning-banner">{state.problem ?? '启动时已指定模型，当前只能查看设置。'}</p>}
      {state && page.kind === 'list' && <>
        <Hint id="settings.profiles" className="panel-description">同一个服务可以配置多个型号。选好默认模型后，也可以让某项任务单独使用一套。</Hint>
        <div className="profile-tools">
          <button type="button" className="button secondary" disabled={busy || state.locked}
            onClick={() => go({ kind: 'import' })}>导入模板</button>
          <button type="button" className="button primary" disabled={busy || state.locked}
            onClick={() => go({ kind: 'edit', value: newProfile() })}>新建模板</button>
        </div>
        {state.profiles.map((p) => {
          const active = state.defaultId === p.id;
          const selected = profileFor(state, 'chat')?.id === p.id;
          const mutable = !busy && !state.locked;
          const used = Object.values(state.tasks).includes(p.id);
          return (
            <article key={p.id} aria-label={p.name} className="profile-card">
              <header>
                <h3>{p.name}</h3>
                {active && <span>默认</span>}
                {selected && <span>当前对话</span>}
                {!p.ready && <span className="error-text">缺少密钥</span>}
              </header>
              <p className="panel-description">{p.provider === 'fake' ? '离线演示' : `${p.model} · ${p.baseUrl}`}</p>
              {p.provider !== 'fake' && <p className="profile-caps">
                {p.capabilities.map((c) => <span key={c} className={p.verified.includes(c) ? 'result-ok' : ''}>
                  {CAPABILITIES[c]}{p.verified.includes(c) ? ' ✓' : ''}
                </span>)}
              </p>}
              <div className="profile-actions">
                {!active && p.capabilities.includes('chat') && <button type="button" className="small-button"
                  disabled={!mutable || !p.ready} onClick={() => {
                    const separate = state.tasks.chat && state.tasks.chat !== p.id;
                    void save(() => assignModelTasks(state.version, p.id, state.tasks),
                      separate ? '已设为默认。对话仍使用单独分配的模板' : '已设为默认对话模型');
                  }}>设为默认</button>}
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
      {state && page.kind === 'edit' && <ProfileEditor value={page.value} previous={page.previous} busy={busy} onCancel={list}
        onSave={(data, key) => void save(() => saveModelProfile(page.previous?.id ?? crypto.randomUUID(), state.version, data, key), '模板已保存')} />}
      {page.kind === 'import' && <ImportTemplate onCancel={list} onLoad={(value) => go({ kind: 'edit', value })} />}
      {state && page.kind === 'tasks' && <TaskPanel state={state} busy={busy}
        onSave={(id, tasks) => void save(() => assignModelTasks(state.version, id, tasks), '任务分配已保存')} />}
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
    </section>
  );
}

function TaskPanel({ state, busy, onSave }: {
  state: ModelProfiles;
  busy: boolean;
  onSave: (id: string, tasks: TaskAssignments) => void;
}) {
  const [defaultId, setDefault] = useState(state.defaultId);
  const [tasks, setTasks] = useState(state.tasks);
  const current = { ...state, defaultId, tasks };
  const select = (task?: ModelTask) => {
    const cap = required(task ?? 'chat');
    const selected = task ? tasks[task] ?? '' : defaultId;
    const available = state.profiles.filter((p) => p.capabilities.includes(cap) && (p.ready || p.id === selected));
    const inherited = task && !tasks[task] && profileFor(current, task);
    return (
      <label key={task ?? 'default'}>
        {task ? TASKS[task] : '默认模型'}
        <select value={selected} onChange={(event) => {
          const id = event.target.value;
          if (!task) return setDefault(id);
          const updated = { ...tasks };
          if (id) updated[task] = id;
          else delete updated[task];
          setTasks(updated);
        }}>
          {task && <option value="">{task === 'embedding' ? '关闭，仅用本地词项' : task === 'chat' ? '跟随默认模型' : '跟随对话'}</option>}
          {available.map((p) => <option key={p.id} value={p.id} disabled={!p.ready}>{p.name}{!p.ready && '（缺少密钥）'}</option>)}
        </select>
        {inherited && !inherited.capabilities.includes(cap) && <span className="error-text">当前对话模型缺少{CAPABILITIES[cap]}能力</span>}
      </label>
    );
  };
  const targets = new Set((Object.keys(TASKS) as ModelTask[])
    .map((t) => profileFor(current, t)).filter((p) => p?.provider === 'openai').map((p) => p?.baseUrl));
  return (
    <form className="profile-editor" onSubmit={(event) => { event.preventDefault(); onSave(defaultId, tasks); }}>
      <Hint id="settings.tasks" className="panel-description">只列出已启用所需能力的模板。新分配只影响之后发起的任务，进行中的回答不换模型。</Hint>
      <fieldset className="field-group" disabled={busy || state.locked}>
        <div className="profile-columns">{select()}{select('chat')}</div>
        <div className="profile-columns">{(Object.keys(TASKS) as ModelTask[]).filter((t) => t !== 'chat').map(select)}</div>
      </fieldset>
      {!!targets.size && <p className="panel-description">执行任务时，相关材料会发送到所选地址，可能产生费用。{[...targets].join('、')}</p>}
      <div className="modal-actions">
        <button className="button primary" disabled={busy || state.locked}>{busy ? '保存中…' : '保存分配'}</button>
      </div>
    </form>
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
