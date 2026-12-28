/** 聊天只等待本机已经提交的动作。后台补题、图解加载、滚动和历史观看都不参与这个屏障。 */
import type { Save } from './model';

type Attempt = { nodeId:string; revision:number; regionId:string; action:Save };
const incomplete = new Map<string,Attempt>();
const focus = new Map<string,string>();
const writes = new Map<string,Map<string,Promise<boolean>>>();
const listeners = new Map<string,Set<() => void>>();

export function focusPractice(nodeId:string, practiceId:string) {
  focus.delete(nodeId);
  focus.set(nodeId,practiceId);
  if (focus.size > 60) focus.delete(focus.keys().next().value as string);
}

export function readPracticeFocus(nodeId:string):string | undefined {
  return focus.get(nodeId);
}

export function onPracticeLeave(nodeId:string, onLeave:()=>void) {
  const group = listeners.get(nodeId) ?? new Set<()=>void>();
  group.add(onLeave);
  listeners.set(nodeId,group);
  return () => {
    group.delete(onLeave);
    if (!group.size) listeners.delete(nodeId);
  };
}

export function rememberAttempt(practiceId:string,attempt:Attempt) {
  incomplete.delete(practiceId);
  incomplete.set(practiceId,attempt);
  // 只留操作和选项编号，永不把题干与个人作答写入全局网页存储。
  if (incomplete.size>60) {
    const oldest = incomplete.keys().next().value as string;
    const expired = incomplete.get(oldest);
    if (expired) releasePractice(expired.nodeId,oldest);
  }
}

export function recoverAttempt(practiceId:string,regionId:string,revision:number) {
  const attempt = incomplete.get(practiceId);
  if (!attempt || attempt.regionId!==regionId || attempt.revision!==revision) return;
  return attempt.action;
}

export async function precedingWrite(nodeId:string,practiceId:string) {
  return await writes.get(nodeId)?.get(practiceId);
}

export function releasePractice(nodeId:string, practiceId:string) {
  const pending = writes.get(nodeId);
  pending?.delete(practiceId);
  incomplete.delete(practiceId);
  if (!pending?.size) writes.delete(nodeId);
}

/** 只在本机目录成功读取后清理失去原题的失败提交。未完成的保存仍等待原回执。 */
export function prunePractice(nodeId:string,regionId:string,entries:Set<string>) {
  const selected = focus.get(nodeId);
  if (selected && !entries.has(selected)) focus.delete(nodeId);
  for (const [id,task] of writes.get(nodeId) ?? []) {
    const draft = incomplete.get(id);
    if (draft?.regionId!==regionId || entries.has(id)) continue;
    void task.then(ok=>{
      if (!ok && writes.get(nodeId)?.get(id)===task && incomplete.get(id)===draft) releasePractice(nodeId,id);
    });
  }
}

export function trackPractice(nodeId:string, practiceId:string, task:Promise<boolean>) {
  const pending = writes.get(nodeId) ?? new Map<string,Promise<boolean>>();
  writes.set(nodeId,pending);
  pending.set(practiceId,task);
  void task.then(ok=>{
    if (ok && pending.get(practiceId)===task) releasePractice(nodeId,practiceId);
  });
  return task;
}

/** 只固定点击发送时已经发生的提交。开始发送后新增的答案由下一问读取。 */
export async function settlePractice(nodeId:string):Promise<boolean> {
  const tasks = [...(writes.get(nodeId)?.values() ?? [])];
  for (const pause of listeners.get(nodeId) ?? []) pause();
  if (!tasks.length) return true;
  // 忙碌或离线时让本轮聊天能单独继续，不把尚未确认的答案当成事实。
  let timer:ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.all(tasks).then(values=>values.every(Boolean)),
      new Promise<boolean>(resolve=>{ timer=setTimeout(()=>resolve(false),750); }),
    ]);
  } finally { clearTimeout(timer); }
}
