import { failureText } from './jobs';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { useAppStore } from '../../shared/store';
import type { Anchor, ConversationNode, Message, ModelSettings, Region } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import { useInspiration } from '../inspiration/useInspiration';
import { bindAnswer } from './model';
import { clearBook, forgetOldSelections, proof } from './notebook';
import { branchPlan } from './preferences';
import { useBranchPad } from './useBranchPad';
import { useChatPrediction } from './useChatPrediction';

interface Options {
  evidence: Omit<Parameters<typeof useInspiration>[0], 'version'>;
  owner?: ConversationNode;
  nodes: Record<string, ConversationNode>;
  messages?: Message[];
  region?: Region;
  settings: ModelSettings | null;
  selectGraph: () => void;
  create: (anchor: Anchor, title: string, question: string, sending: boolean) => ConversationNode | undefined;
}
export interface InlineHint {
  text?: string;
  partial?: boolean;
  related?: string;
  busy: boolean;
  failed?: boolean;
  warning?: string;
  stop?: () => void;
  dismiss: () => void;
  fill: () => void;
}
export interface BranchTrigger {
  active?: string;
  open: (anchor: Anchor, selection?: string, occurrence?:number) => void;
  note?: string;
}

/** 输入框只读建议。唯一写入路径是用户明确要求补全。 */
export function useIntentEngine(options: Options) {
  const { owner, nodes, messages, settings, evidence, region } = options;
  useEffect(forgetOldSelections, []);
  const flow = useChatPrediction(settings,nodes,owner,messages,region);
  const { jobs, book, model, version, policy, thought } = flow;
  const { target, chat, ideas, first, mapping, autoFirst, autoMap } = policy;
  const isHere = useEvent((id:string) => {
    const active = useAppStore.getState();
    return active.activeNodeId === id && owner?.id === id && !owner.virtual && !owner.lockedBy
      && (!evidence.node || owner.regionId === active.activeRegionId);
  });
  const { pad, open, close, opening, mapNotice, reveal } = useBranchPad(flow,{ ...options,present:isHere,focusInput:evidence.focus });
  const last = messages?.[messages.length - 1];
  const bound = owner && last && chat ? bindAnswer(owner,last,version,undefined,policy.embedded) : undefined;
  const queued = bound && jobs.lookup(bound.key,'chat');
  const pending = queued?.studyStamp ? undefined : queued;
  const current = bound && last && book?.next?.model === model && book.next.proof === proof(last) && flow.checked(book.next.study) ? book.next : undefined;
  const empty = owner && !owner.virtual && !owner.lockedBy && !owner.rounds && !messages?.length;
  const intro = empty && !opening ? thought : undefined;
  const [dismissed, hide] = useState<string>();
  const [chosen, choose] = useState<{key:string; model:string; cached:boolean; title:string; question:string}>();
  const [folded, fold] = useState<string>();
  const key = intro?.key ?? bound?.key;
  const idea = ideas && chosen && chosen.key === key && chosen.model === model &&
    (!chosen.cached || current?.capsule?.question === chosen.question) ? chosen : undefined;
  const picked = !!idea;
  const related = useMemo(() => {
    if (!ideas || !key || picked || folded === key || pad || !owner) return;
    return {
      cached:current?.fromChatModel ? current.capsule : null, notice:flow.newIdea === key,
      open:(item:{title:string;question:string}) => {
        if (!isHere(owner.id) || !evidence.canPrefill(owner.id)) return;
        hide(undefined);
        choose({key,model,cached:item === current?.capsule,title:item.title,question:item.question});
        evidence.focus();
      },
      dismiss:()=>fold(key),
    };
  },[ideas,current?.capsule,current?.fromChatModel,key,model,picked,folded,pad,owner,evidence.canPrefill,evidence.focus,isHere,flow.newIdea]);
  const inspiration = useInspiration({ ...evidence, paused:evidence.paused || !!pad || !ideas,
    answer:ideas ? evidence.answer : undefined, receiver:model, version, related });
  const text = opening?.text ?? (picked && idea ? idea.question : intro?.text ?? current?.text ?? pending?.frame?.completion);
  // 只在进入会话或把已有草稿清空时检查一次。新回答走原来的完成回调，切换时不预生成分支。
  const typed = useStore(evidence.drafts, texts => !!(owner && texts[owner.id]));
  const visit = useRef<string>();
  const wake = policy.embedded && chat && owner && !typed ? JSON.stringify([owner.id,model]) : undefined;
  const occupied = !!(queued || current?.text || current?.dismissed || key && key === dismissed);
  const blocked = evidence.paused || !!pad || !!opening || !!inspiration.preview;
  const recover = useEvent(() => {
    if (owner && !blocked && !occupied && isHere(owner.id) && evidence.canPrefill(owner.id)) flow.recoverChat();
  });
  useEffect(() => {
    if (!wake) { visit.current = undefined; return; }
    if (visit.current === wake) return;
    visit.current = undefined;
    if (!bound?.key) return;
    if (occupied || jobs.failed(bound.key,'chat')) { visit.current = wake; return; }
    if (blocked) return;
    const timer = window.setTimeout(() => { visit.current = wake; recover(); },280);
    return () => window.clearTimeout(timer);
  },[wake,bound?.key,blocked,occupied,jobs,recover]);
  const partial = !!(opening?.partial || !picked && (intro?.partial || pending && !pending.frame?.complete));
  const busy = !!(opening?.busy || !picked && (pending || intro?.busy));
  const failure = !picked && ((bound && jobs.failure(bound.key,'chat')) || (intro && jobs.failure(intro.key,'opening')));
  const failed = !!failure;
  const dismiss = useEvent(() => {
    if (opening) return opening.dismiss();
    if (!key) return;
    if (picked) { choose(undefined); fold(key); return; }
    jobs.cancel(task => task.key === key && (task.parts.includes('chat') || task.parts.includes('opening')));
    if (owner && isHere(owner.id) && (intro || current)) flow.save(owner, data => {
      if (intro && data.opening?.proof === key && data.opening.model === model) delete data.opening;
      if (current && data.next?.proof === current.proof && data.next.model === model) {
        data.next.text = null;
        data.next.dismissed = true;
      }
    });
    hide(key);
  });
  const fill = useEvent(() => {
    if (!owner || !isHere(owner.id) || pad || !text || partial) return;
    const prefix = opening?.prefix ?? '';
    if (prefix ? evidence.drafts.getState()[owner.id] !== prefix : !evidence.canPrefill(owner.id)) return;
    evidence.setDraft(owner.id,prefix + text);
    if (picked) { choose(undefined); fold(key); }
  });
  const inline: InlineHint | undefined = !pad && !inspiration.preview && (opening || key && key !== dismissed) && (text || busy || failed)
    ? { text, partial, related:picked && idea ? idea.title : undefined, busy, failed, warning:failureText(failure || undefined), dismiss, fill } : undefined;
  const note = target && (first || mapping) ? branchPlan(first,mapping) + target.to + (target.local ? '' : '，可能收费。') : undefined;
  const trigger = useMemo(() => ({ active:pad?.anchor.messageId, open, note }), [pad?.anchor.messageId,open,note]);
  const disclosure = target && (chat || owner?.regionId !== 'capsules' && (autoFirst || autoMap))
    ? { ...target, note:(policy.embedded && policy.automation === 'explore' ? '新回答后预测。获准的练习变化会在本机后台更新建议。' : '新回答后最多预测一次。') + '将本轮问答与允许的前文交给 ' + target.to + (target.local ? '。' : '，可能收费。') }
    : undefined;
  const invalidate = useEvent((node:ConversationNode, moved:string[], deleted:boolean) => {
    jobs.cancel(task => task.node === node.id);
    if (deleted) return clearBook(node.id);
    flow.save(node, data => {
      data.pages = data.pages.filter(p => !moved.includes(p.answer));
      if (!data.pages.some(p => p.id === data.active)) delete data.active;
      delete data.next;
      delete data.name;
      delete data.opening;
    });
  });
  const activePredictions = () => jobs.active().map(job => ({
    ...job, node: (job.node === owner?.id ? owner : nodes[job.node])?.title || '其他会话',
  }));
  return { trigger, pad, inline, opening, disclosure, inspiration, mapNotice, reveal, activePredictions, forAnswer:flow.begin, close, invalidate,
    startName:flow.startName, stopName:flow.stopName, nameHint:flow.nameHint, startThought:flow.startThought };
}
export type IntentEngine = ReturnType<typeof useIntentEngine>;
export type BranchPad = NonNullable<IntentEngine['pad']>;
