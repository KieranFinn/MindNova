import { useLayoutEffect, useMemo, useState } from 'react';
import { useTip } from '../../shared/Hint';
import { creationResult } from '../../shared/pending';
import { quote, shortTitle } from '../../shared/text';
import type { Anchor, ConversationNode, Message } from '../../shared/types';
import { useStudyAccess } from './useStudyAccess';
import { useEvent } from '../../shared/useEvent';
import { bindAnswer, viewKey, visibleBranches } from './model';
import { directionMark, ensurePage, findPage, ownsSelection, proof, readBook, type Draft, type Page, type Row } from './notebook';
import type { useChatPrediction } from './useChatPrediction';

interface Options {
  owner?: ConversationNode;
  nodes: Record<string, ConversationNode>;
  messages?: Message[];
  present: (id:string)=>boolean;
  focusInput: () => void;
  selectGraph: () => void;
  create: (anchor:Anchor, title:string, question:string, sending:boolean) => ConversationNode | undefined;
}
interface Handoff {
  child: string;
  source: ConversationNode;
  answer: Message;
  selection?: string;
  occurrence?: number;
  model: string;
  key: string;
  text?: string;
  picked?: string;
}

function directionShortcut(event:React.MouseEvent | undefined, button:0|2) {
  return event?.button === button && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
    && (button === 2 || event.detail > 0);
}

const written = (draft?:Draft) => !!(draft?.title?.trim() || draft?.text.trim());

/** 预览只引用来源。用户手写按方向的稳定编号保存，即使某条流中止也不丢。 */
export function useBranchPad(flow:ReturnType<typeof useChatPrediction>,
  {owner,nodes,messages,present,focusInput,selectGraph,create}:Options) {
  const { book, jobs, model, version, policy:{first,mapping,limit,embedded}, save, startBranch } = flow;
  const [focus, bump] = useState(1);
  const [arriving, expect] = useState<string>();
  const [handoff, transfer] = useState<Handoff>();
  const page = book?.active ? book.pages.find(p => p.id === book.active) : undefined;
  const answer = page && messages?.find(a => a.id === page.answer && a.nodeId === owner?.id && a.role === 'assistant'
    && a.status === 'completed' && (a.revision ?? '') === page.revision && proof(a) === page.proof);
  const selection = page?.selection;
  const occurrence = page?.occurrence ?? 0;
  const binding = owner && answer && bindAnswer(owner,answer,version,selection,embedded,occurrence);
  const key = binding?.key ?? '';
  const predictive = !!binding && (first || mapping);
  const known = page?.model === model && flow.checked(page.study);
  const question = first && binding ? jobs.lookup(key,'first') : undefined;
  const map = mapping && binding ? jobs.lookup(key,'map') : undefined;
  const fromChat = question && question.parts.includes('chat');
  const phrase = first && binding ? (known ? page?.first : undefined) ??
    (fromChat ? question?.frame?.first : question?.frame?.completion) : undefined;
  const preview = map && map.frame?.branches;
  const rows = useMemo(() => {
    if (!owner || !answer || !mapping || !binding) return [];
    const hinted = preview && map ? preview.map(row => ({title:row.title, question:row.question, id:map.id + '/' + row.index})) : [];
    const all = visibleBranches(known && !page?.empty && page?.rows || hinted,binding.input,Object.values(nodes));
    return all.slice(0,limit ?? undefined);
  },[owner,answer,mapping,key,preview,known,page?.rows,limit,nodes]);
  // 更新方向只替换模型内容。已改写的方向即使不再被推荐，也能从原位置找回自己的文字。
  const detached = page ? Object.keys(page.edits).filter(id => id &&
    written(page.edits[id]) && !rows.some(row => row.id === id)) : [];
  const chosen = page?.picked;
  const pick = rows.find(row => row.id === chosen);
  const draftKey = pick?.id ?? (chosen && page?.edits[chosen] ? chosen : '');
  const draft = page?.edits[draftKey];
  const suggestion = draftKey ? pick?.question : phrase ?? undefined;
  const partial = !!(draftKey ? map && !preview?.some(r => map.id+'/'+r.index === draftKey && r.complete)
    : question && !(fromChat ? question.frame?.firstComplete : question.frame?.complete));
  const readyForShortcut = !!(known && page?.rows?.length && !page.empty);
  const shortcut = useTip()('Shift＋左键创建分支\nShift＋右键拒绝方向');
  const active = owner && page && !owner.lockedBy && !owner.virtual && !!answer;
  const anchor = owner && answer && { nodeId:owner.id, messageId:answer.id, selection };
  const mutate = useEvent((edit:(item:Page)=>void) => {
    if (!owner || !active || !present(owner.id)) return;
    save(owner,data => {
      const entry = data.pages.find(p => p.id === page.id && data.active === p.id);
      if (entry) edit(entry);
    });
  });
  const stop = useEvent(() => jobs.cancel(t => t.key === key && (t.parts.includes('first') || t.parts.includes('map'))));
  const close = useEvent(() => {
    if (!owner || !page) return;
    stop();
    save(owner,data => { if (data.active === page.id) delete data.active; });
  });
  const open = useEvent((target:Anchor, selected?:string, index:number=0) => {
    if (!owner || !present(target.nodeId) || owner.regionId === 'capsules' || owner.virtual || owner.lockedBy) return;
    const source = messages?.find(m => m.id === target.messageId && m.nodeId === owner.id &&
      m.role === 'assistant' && m.status === 'completed');
    if (!source) return;
    const retry = embedded && page?.empty && !question && !map && !draft?.text && !draft?.title;
    if (active && source.id === answer.id && selected === selection && index === occurrence && !retry
      && (!selected || ownsSelection(owner,page.id))) return close();
    if (active) stop();
    const cached = book && findPage(book,source,selected,index);
    expect(mapping && !(cached?.model === model && cached.rows && !cached.empty) ? source.id : undefined);
    save(owner,data => { data.active = ensurePage(data,source,model,selected,index).id; });
    bump(n => n+1);
    if (!bindAnswer(owner,source,version,selected,embedded,index)) return;
    if (mapping) selectGraph();
    startBranch(source,selected,index);
  });
  const edit = useEvent((id:string, field:string, value:Draft) => {
    if (id !== page?.id || field !== draftKey) return;
    mutate(p => {
      const mark = p.edits[field]?.mark ?? (pick && !partial ? directionMark(pick) : undefined);
      p.edits[field] = { ...value, mark };
    });
  });
  const accept = useEvent((id:string,title:string,text:string,sending:boolean,field:string=draftKey) => {
    if (!active || !owner || !anchor || page.id !== id || !present(owner.id) || !title.trim() || sending && !text.trim()) return;
    const original = page.edits[field];
    const child = create(anchor,title.trim(),text,sending);
    if (!child) return;
    save(owner,data => { if (data.active === id) delete data.active; });
    const ready = creationResult(child.id) ?? Promise.resolve(true);
    // 模型与建分支回执可能按任意顺序到达。先显示子节点，等两边都有结果再移除原方向。
    void Promise.all([ready, field ? map?.finished : undefined]).then(([ok]) => {
      if (!ok || readBook(owner).pages.every(p => p.id !== id)) return;
      save(owner,data => {
        const source = data.pages.find(p => p.id === id);
        if (!source) return;
        if (source.picked === field) delete source.picked;
        if (field && source.rows) {
          const final = source.rows.find(r => r.id === field);
          if (final && !sending) transfer(active => active?.child === viewKey(child,-1) && active.picked === field
            ? {...active,text:final.question} : active);
          source.rows = source.rows.filter(r => r.id !== field);
        }
        if (JSON.stringify(source.edits[field]) === JSON.stringify(original)) delete source.edits[field];
      });
    });
    if (sending || !binding || !(field ? mapping : first)) { stop(); return; }
    const hint = field === draftKey ? (partial ? undefined : suggestion) : rows.find(r=>r.id===field)?.question;
    transfer({ child:viewKey(child,-1), model, source:owner, answer, selection, occurrence, key,
      text:hint, picked:field || undefined });
  });
  // 鼠标和触屏只操作当前页已生成的方向，不能把流式预览、独立草稿或旧手势当成正式方向。
  const applyDirection = useEvent((item:Row, action:'accept'|'reject') => {
    if (!active || !owner || !present(owner.id) || !readyForShortcut) return;
    const target = rows.find(row => row.id === item.id);
    if (!target) return;
    if (action === 'accept') {
      const saved = page.edits[target.id];
      const title = shortTitle(saved?.title?.trim() || target.title);
      const content = (selection ? quote(selection) : '') + (saved?.text || target.question);
      return accept(page.id,title,content,false,target.id);
    }
    mutate(p => {
      if (p.model !== model || !p.rows?.some(row => row.id === item.id)) return;
      // 保留空数组表示这批已处理完，重开不补发。手写内容仍由独立草稿持有。
      p.rows = p.rows.filter(row => row.id !== item.id);
      if (p.picked === item.id && !written(p.edits[item.id])) delete p.picked;
    });
  });
  const pickItem = useEvent((item?:Row|string, click?:React.MouseEvent) => {
    if (!active || !owner || !present(owner.id)) return;
    const target = typeof item === 'string' ? undefined : item && rows.find(row => row.id === item.id);
    if (typeof item === 'string' ? !detached.includes(item) : item && !target) return;
    if (target && readyForShortcut && directionShortcut(click,0)) return applyDirection(target,'accept');
    mutate(p => { p.picked = typeof item === 'string' ? item : target?.id; });
    bump(n => n+1);
    focusInput();
  });
  const rejectItem = useEvent((item?:Row, click?:React.MouseEvent) => {
    if (!item || !click || !directionShortcut(click,2)) return false;
    click.preventDefault();
    click.stopPropagation();
    applyDirection(item,'reject');
    return true;
  });
  const child = handoff && owner && !owner.rounds && !messages?.length && handoff.model === model &&
    viewKey(owner,-1) === handoff.child && (handoff.picked ? mapping : first) ? handoff : undefined;
  useLayoutEffect(() => {
    if (handoff && !child) transfer(undefined);
  },[handoff,child]);
  const stored = child && findPage(readBook(child.source),child.answer,child.selection,child.occurrence);
  const permitted = useStudyAccess(version,embedded ? flow.localRevision : undefined,stored?.study);
  const opening = (() => {
    if (!child) return;
    const pending = jobs.lookup(child.key,child.picked ? 'map' : 'first');
    if (!permitted(stored?.study)) return;
    const saved = child.text ?? (stored?.model !== model ? undefined : child.picked
      ? stored.rows?.find(r=>r.id===child.picked)?.question : stored.first ?? undefined);
    const frame = pending?.frame;
    const row = frame?.branches?.find(r => pending?.id + '/' + r.index === child.picked);
    const merged = pending?.parts.includes('chat');
    const text = saved ?? (child.picked ? row?.question : merged ? frame?.first : frame?.completion);
    const complete = child.picked ? row?.complete : merged ? frame?.firstComplete : frame?.complete;
    return { original:child.selection ?? child.answer.content, prefix:child.selection ? quote(child.selection) : '',
      text, partial:!saved && !!pending && !complete, busy:!saved && !!pending,
      dismiss:()=>{ jobs.cancel(t => t.key === child.key); transfer(undefined); } };
  })();
  const firstError = first ? jobs.failure(key,'first') : undefined;
  const mapError = mapping ? jobs.failure(key,'map') : undefined;
  const pad = active && anchor && answer && owner ? {
    key:page.id, anchor, answer, selection, predictive, rows, detached, pick, focus, edit, draft, draftKey,
    draftLabel:(id:string)=>shortTitle(page.edits[id]?.title || page.edits[id]?.text || ''),
    fresh:arriving === answer.id, limit, shortcut:readyForShortcut ? shortcut : undefined,
    accept, close, pickItem, rejectItem, applyDirection, readyForShortcut, stop, suggestion, partial,
    empty:predictive && known && page.empty && !map && !question,
    thinking:!!question && !question.studyStamp, mapping:!!map && !map.studyStamp, failed:!!firstError, mapFailed:!!mapError, failure:firstError ?? mapError,
  } : undefined;
  // 手动分支在第一个能展示的标题出现时提醒。预览和最终结果共用任务编号。
  const livePad = pad && map && preview?.length && pad.rows.some(row => row.id.startsWith(map.id+'/'));
  // 自动预生成不占输入框。若用户趁生成时展开，直接接入这条流，不能重新请求。
  const arrival = flow.arrival;
  const latest = messages?.[messages.length - 1];
  const auto = !pad && mapping && owner && latest ? bindAnswer(owner,latest,version,undefined,embedded) : undefined;
  const task = auto && flow.policy.autoMap ? jobs.lookup(auto.key,'map') : undefined;
  const liveAuto = task?.frame?.branches && auto && visibleBranches(task.frame.branches,auto.input,Object.values(nodes)).length
    ? task.id : undefined;
  const cached = auto && flow.policy.autoMap && arrival?.automatic && book && latest && findPage(book,latest);
  const available = cached && cached.id === arrival?.page && cached.model === model && flow.checked(cached.study)
    && owner && latest && visibleBranches(cached.rows ?? [],{nodeId:owner.id,regionId:owner.regionId,messageId:latest.id},Object.values(nodes));
  const autoNotice = liveAuto ?? (available && available.length ? arrival?.id : undefined);
  const reveal = autoNotice && owner && latest ? () => {
    if (!present(owner.id)) return;
    save(owner, data => {
      const saved = findPage(data,latest);
      if (liveAuto && auto && jobs.lookup(auto.key,'map')?.id === liveAuto) {
        data.active = ensurePage(data,latest,model).id;
      } else if (saved && saved.model === model && saved.rows?.length) data.active = saved.id;
    });
    bump(n => n + 1);
  } : undefined;
  const mapNotice = livePad ? map.id : pad
    ? (arrival?.page === pad.key && pad.rows.length ? arrival.id : undefined)
    : autoNotice;
  return { pad, open, close, opening, mapNotice, reveal };
}
