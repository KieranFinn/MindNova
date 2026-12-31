import { useLayoutEffect, useMemo, useReducer, useRef } from 'react';
import { predictIdea, predictIntent } from '../../shared/api/intent';
import type { ConversationNode, Message, ModelSettings, Region } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import { predictions, type Part } from './jobs';
import { bindAnswer, viewKey, type Mode } from './model';
import { clearPrediction, directions, ensurePage, findPage, ownsSelection, proof, readBook, reconnectEdits, saveBook, wasRemoved, type Book, type Next, type Page } from './notebook';
import { useStudyAccess, useStudyRefresh } from './useStudyAccess';
import { reviewBudget, useIntentPolicy } from './preferences';

type RequestOptions = {
  automatic?: boolean; selection?: string; occurrence?: number; studyStamp?: string; recover?: boolean;
};
type Receive = (answer:Message) => void;
type Origin = { nodeId:string; messageId:string; revision:string };

/** 从回答完成、打开分支、新思路三个入口共用调度器。只把最终校验通过的字段写入本机。 */
export function useChatPrediction(settings:ModelSettings|null, nodes:Record<string,ConversationNode>,
  owner?:ConversationNode, messages?:Message[], region?:Region) {
  const policy = useIntentPolicy(settings);
  const { chat, autoFirst, autoMap, first, mapping, ideas, embedded, parallel, limit, resources } = policy;
  const version = settings?.version ?? -1;
  const engine = settings?.intentSource === 'api' ? undefined : settings?.localIntent;
  const localRevision = engine?.revision;
  const model = JSON.stringify([version,localRevision,engine?.selected]);
  const [epoch, refresh] = useReducer(n => n + 1, 0);
  // 仅记录本窗口刚刚通过校验的整批方向。读回历史缓存不触发边缘提示。
  const arrival = useRef<{id:string; page:string; automatic:boolean}>();
  const newIdea = useRef<string>();
  const visibleOwner = useEvent(() => owner?.id);
  const frame = useRef<number>();
  const notify = useEvent(() => {
    if (!frame.current) frame.current = requestAnimationFrame(() => {
      frame.current = undefined;
      refresh();
    });
  });
  const lifetime = JSON.stringify([model,policy.automation,policy.allowed,chat,autoFirst,autoMap,first,mapping,ideas,
    policy.name,policy.opening,embedded,parallel,limit,resources,policy.backgroundWindow]);
  const jobs = useMemo(() => predictions(notify,parallel,embedded),[notify,lifetime,parallel,embedded]);
  useLayoutEffect(() => () => {
    jobs.clear();
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = undefined;
  }, [jobs]);

  const scope = owner && viewKey(owner,-1);
  const book = useMemo(() => owner && readBook(owner),[scope,epoch]);
  const latest = owner && messages?.slice().reverse().find(m => m.nodeId === owner.id && m.role === 'assistant' && m.status === 'completed');
  // 旧版普通建议没有练习版本。只探测是否已有新的授权反馈，缺少凭据不能解锁个人内容。
  const legacy = owner && embedded && policy.allowed && latest?.revision && !latest.context?.studySeqs?.length &&
    !latest.context?.audit?.studyLinked && bindAnswer(owner,latest,version,undefined,true) &&
    (book?.next && book.next.model === model && book.next.proof === proof(latest) && !book.next.study ||
      book?.name && book.name.model === model && !book.name.study ||
      book?.pages.some(p => p.answer === latest.id && p.model === model && !p.study && (p.first !== undefined || p.rows)))
    ? { nodeId:owner.id, messageId:latest.id, revision:latest.revision, regionId:owner.regionId,
        adoptionVersion:owner.adoptionVersion ?? null, proof:'' } : undefined;
  const checked = useStudyAccess(version,embedded && policy.allowed ? localRevision : undefined,legacy,
    book?.next?.study,book?.name?.study,book?.opening?.study,
    ...(book?.pages.filter(p => p.id === book.active || p.answer === latest?.id).map(p => p.study) ?? []));
  const save = useEvent((node:ConversationNode, edit:(entry:Book)=>void) => {
    saveBook(node,edit);
    refresh();
  });
  const find = useEvent((id:string) => owner?.id === id ? owner : nodes[id]);
  const current = useEvent((source:ConversationNode, answer?:Message) => {
    const visible = find(source.id);
    if (wasRemoved(source.id)) return false;
    if (!visible) return source.regionId !== region?.id;
    if (visible.lockedBy || visible.virtual || viewKey(visible,-1) !== viewKey(source,-1)) return false;
    if (!answer) return source.title === visible.title;
    if (owner?.id !== source.id || !messages) return true;
    const actual = messages.find(a => a.id === answer.id);
    return !!actual && actual.status === 'completed' && proof(actual) === proof(answer);
  });

  function ask(source:ConversationNode, answer:Message, options:RequestOptions) {
    const {automatic=false, selection, occurrence=0, studyStamp, recover=false} = options;
    if (recover && !(embedded && localRevision && chat)) return;
    const binding = bindAnswer(source,answer,version,selection,embedded,occurrence);
    if (!policy.allowed || !binding) return;
    const { key } = binding;
    const entry = readBook(source);
    const page = findPage(entry,answer,selection,occurrence);
    if (selection && !ownsSelection(source,page?.id)) return;
    const old = latest?.id === answer.id ? legacy : undefined;
    const stale = page?.model === model && checked.changed(page.study ?? old);
    // 空结果只在下一次主动操作时重新取。本机可重试，API 不会静默重复计费。
    const retry = !automatic && embedded && page?.empty;
    const known = page?.model === model && !stale && !retry ? page : undefined;
    const branches = source.regionId !== 'capsules';
    const cached = entry.next?.model === model && entry.next.proof === proof(answer) && entry.next;
    const update = studyStamp && stale === studyStamp;
    const next = !selection && automatic && chat && !jobs.lookup(key,'chat') && (studyStamp
      ? cached && cached.text !== null && checked.changed(cached.study ?? old) === studyStamp
      : !cached || !!checked.changed(cached.study ?? old) ||
        recover && cached.text === null && !cached.dismissed && checked(cached.study));
    const question = !recover && branches && (studyStamp ? update && first && page?.first !== undefined : automatic ? autoFirst : first)
      && known?.first === undefined && !jobs.lookup(key,'first');
    const map = !recover && branches && (studyStamp ? update && mapping && !!page?.rows : automatic ? autoMap : mapping)
      && !known?.rows && !jobs.lookup(key,'map');
    if (!automatic && (question || map) && embedded) {
      jobs.cancel(job => job.priority > 0 && job.parts.every(part => part === 'chat') && !jobs.lookup(job.key,'chat')?.frame);
    }
    if (!automatic) jobs.promote(key);
    if (!next && !question && !map) return;
    const mode:Mode = next ? 'chat' : question ? 'branch' : 'branches';
    const parts:Part[] = [];
    if (next) parts.push('chat');
    if (question) parts.push('first');
    if (map) parts.push('map');
    const input = { ...binding.input, ...resources, mode, localRevision, automatic, limit,
      window:automatic ? policy.backgroundWindow : resources.window,
      capsule:ideas && branches && !embedded && !reviewBudget(settings,version),
      withFirst:!!(next && question), withDirections:!!(map && mode !== 'branches') };
    jobs.run({
      key, node:source.id, parts, studyStamp, selection:!!selection, priority:!automatic ? 0 : next ? 1 : 2,
      send:(signal,preview) => predictIntent(input,signal,preview),
      commit(result,id) {
        if (!current(source,answer) || studyStamp && result.studyProof !== studyStamp) return;
        if (selection && !ownsSelection(source,page?.id)) return;
        const skipped = result.missing ?? [];
        const live = jobs.lookup(key,'map')?.frame?.branches;
        save(source,data => {
          const rev = proof(answer);
          const study = result.studyProof && answer.revision ? {proof:result.studyProof,nodeId:source.id,
            messageId:answer.id,revision:answer.revision,regionId:source.regionId,adoptionVersion:source.adoptionVersion ?? null} : undefined;
          if (next && !skipped.includes('chat')) {
            if (input.capsule && result.capsule && visibleOwner() === source.id &&
                (data.next?.proof !== rev || data.next.capsule?.title !== result.capsule.title)) {
              newIdea.current = key;
            }
            data.next = { model, study, proof:rev, text:result.completion,
              ...(input.capsule && result.capsule ? { capsule:result.capsule, fromChatModel:true } : {}) };
            delete data.opening;
          }
          if (!question && !map) return;
          const saved = ensurePage(data,answer,model,selection,occurrence);
          const { rows:previous, picked } = saved;
          if (saved.study?.proof !== study?.proof) clearPrediction(saved);
          saved.study = study;
          if (question && !skipped.includes(next ? 'first' : 'branch')) {
            saved.first = (next ? result.first : result.completion) ?? null;
          }
          if (map && !skipped.includes('branches')) {
            const exclude = [saved.first, !selection && data.next?.proof === rev ? data.next.text : null];
            saved.rows = directions(result.branches,exclude,limit,id,live);
            // 同一方向保留稳定身份和未发草稿。不能把旧草稿套在无关的新方向上。
            if (studyStamp && previous) for (const row of saved.rows) {
              const same = previous.find(item => item.title === row.title && item.question === row.question);
              if (same) {
                row.id = same.id;
                if (same.id === picked) saved.picked = same.id;
              }
            }
            reconnectEdits(saved);
            if (visibleOwner() === source.id && saved.rows.some(row =>
              !previous?.some(old => old.title === row.title && old.question === row.question))) {
              arrival.current = {id, page:saved.id, automatic};
            }
            // 本机没给方向时，保留首问，下次打开只补方向。用户用完或拒绝后的 [] 仍表示已处理。
            if (embedded && !saved.rows.length) delete saved.rows;
          }
          if (!saved.first && !saved.rows?.length && !skipped.length) saved.empty = true;
          else delete saved.empty;
        });
      },
    });
  }

  const asked = useRef(new Set<string>());
  const activeJobs = useEvent(() => jobs);
  const begin = useEvent((id:string, used:number):Receive|undefined => {
    if ((!chat && !autoFirst && !autoMap) || used !== version) return;
    const source = find(id);
    return answer => {
      if (activeJobs() !== jobs || answer.nodeId !== id) return;
      const origin = source ?? find(id);
      const binding = origin && bindAnswer(origin,answer,used,undefined,embedded);
      if (!origin || !binding || asked.current.has(binding.key)) return;
      const visible = find(id);
      if (wasRemoved(id) || visible && viewKey(visible,used) !== viewKey(origin,used)) return;
      asked.current.add(binding.key);
      if (asked.current.size > 128) asked.current.delete(asked.current.values().next().value ?? '');
      jobs.cancel(task => task.node === id && task.key !== binding.key && (task.parts.includes('chat') || task.parts.includes('opening')));
      ask(origin,answer,{automatic:true});
    };
  });
  const startBranch = useEvent((answer:Message, selection?:string, occurrence:number=0) => {
    if (!owner) return;
    if (selection) jobs.select(bindAnswer(owner,answer,version,selection,embedded,occurrence)?.key);
    ask(owner,answer,{selection,occurrence});
  });
  const recoverChat = useEvent(() => {
    if (owner && latest && latest === messages?.[messages.length-1] && !book?.active && embedded && chat) {
      ask(owner,latest,{automatic:true,recover:true});
    }
  });

  const origin:Origin|undefined = owner && latest?.revision && bindAnswer(owner,latest,version,undefined,embedded) &&
    owner.regionId === region?.id && !owner.adoptionVersion && !owner.hasReferences
    ? { nodeId:owner.id, messageId:latest.id, revision:latest.revision } : undefined;
  const ideaKey = (node:ConversationNode, purpose:'name'|'opening') => {
    const key = [viewKey(node,-1),node.title,region?.name];
    if (purpose === 'name' && origin?.nodeId === node.id) key.push(origin.messageId,origin.revision);
    return JSON.stringify(key);
  };
  function startIdea(source:ConversationNode, purpose:'name'|'opening', basis?:Origin, studyStamp?:string) {
    if (!policy[purpose] || source.regionId !== region?.id || source.virtual || source.lockedBy
      || source.adoptionVersion || source.hasReferences || !source.title.trim()) return;
    const key = ideaKey(source,purpose);
    const saved = readBook(source)[purpose];
    if (saved?.model === model && saved.proof === key && !checked.changed(saved.study ?? (purpose === 'name' ? legacy : undefined))) return;
    jobs.run({
      key,node:source.id,parts:[purpose],studyStamp,priority:studyStamp ? 2 : 0,
      send:(signal,preview) => predictIdea({ purpose, nodeId:source.id, regionId:source.regionId, title:source.title, origin:basis,
        ...(studyStamp && {automatic:true}), ...resources, modelVersion:version,localRevision },signal,preview),
      commit(result) {
        if (!current(source) || studyStamp && result.studyProof !== studyStamp || (purpose === 'opening' && find(source.id)?.rounds)) return;
        const study = basis && result.studyProof ? {...basis,regionId:source.regionId,adoptionVersion:null,proof:result.studyProof} : undefined;
        save(source,data => { data[purpose] = {model,proof:key,text:result.completion,study}; });
      },
    });
  }
  function idea(source:ConversationNode|undefined, purpose:'name'|'opening') {
    if (!source || !policy[purpose] || source.regionId !== region?.id || source.hasReferences || source.adoptionVersion
        || source.lockedBy || source.virtual) return;
    const key = ideaKey(source,purpose);
    const saved = (source.id === owner?.id ? book : readBook(source))?.[purpose];
    const pending = jobs.lookup(key,purpose);
    const text = saved?.model === model && saved.proof === key && checked(saved.study) ? saved.text : pending?.frame?.completion;
    return { key, busy:!!pending && !pending.studyStamp, text:text ?? undefined, partial:!!pending && !pending.studyStamp && !pending.frame?.complete };
  }
  const nameSource = region && (owner?.regionId === region.id ? owner : nodes[region.rootNodeId]);
  // 本机只更新当前回答已请求过的建议。没有打开过的按需入口仍然按需，历史分叉不随练习改写。
  const active = book?.pages.find(p => p.id === book.active);
  const home = book && latest && findPage(book,latest);
  const changed = (row?:Next|Page) => row?.model === model && (row.study ?? legacy)?.messageId === latest?.id
    ? checked.changed(row.study ?? legacy) : undefined;
  const stamp = policy.automation === 'explore' && embedded && policy.allowed && latest && latest === messages?.[messages.length-1] && owner && !owner.lockedBy &&
    (chat && book?.next?.text !== null && changed(book?.next) || policy.name && changed(book?.name)
      || (first || mapping) && (changed(home) || changed(active)));
  useStudyRefresh(stamp || undefined, revision => {
    if (!owner || !latest || !embedded || !policy.allowed || policy.automation !== 'explore') return;
    jobs.cancel(task => task.node === owner.id && !!task.studyStamp && task.studyStamp !== revision);
    ask(owner,latest,{automatic:true,studyStamp:revision});
    if (active?.selection && changed(active) === revision) {
      ask(owner,latest,{automatic:true,selection:active.selection,occurrence:active.occurrence,studyStamp:revision});
    }
    if (origin && changed(book?.name) === revision && book?.name?.proof === ideaKey(owner,'name')) {
      startIdea(owner,'name',origin,revision);
    }
  });
  const startName = useEvent(() => { if (nameSource) startIdea(nameSource,'name',origin); });
  const stopName = useEvent(() => jobs.cancel(task => task.parts.includes('name')));
  const startThought = useEvent((root:ConversationNode, ready?:Promise<boolean>) => {
    if (!policy.opening) return;
    void (ready ?? Promise.resolve(true)).then(ok => {
      if (ok && jobs === activeJobs()) startIdea(root,'opening',origin);
    });
  });
  return { model, version, policy, book, jobs, checked, localRevision, save, begin, startBranch, recoverChat, startName, stopName, startThought,
    arrival:arrival.current, newIdea:newIdea.current,
    nameHint:idea(nameSource,'name'), thought:idea(owner,'opening') };
}
