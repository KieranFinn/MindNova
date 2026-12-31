import { onPhone } from '../../shared/shell';
import { calm } from '../../shared/motion';
import { DROP, HOME, destination, drop, enqueue, pick, release, touch, visible, type Act, type Place, type Route, type Visit } from './route';
import type { Felt } from './feelings';
import { act as cueAct, felt, useCompanion } from './signals';

// 功能侧只说发生了什么。没唤醒或悬浮在桌面时一律忽略，不改变任何业务状态。
const OUT = 180;
let timer:ReturnType<typeof setTimeout> | undefined;
let bound:Place | undefined;
/** 画布此刻挂在哪。侧栏收着时没有地方接住它，就是空的。 */
let standing:Place | undefined;
const expiry = new Map<string,ReturnType<typeof setTimeout>>();

/** 换位置才淡入。切换对话时标题栏整块重建，仍在同一处，不算换位置。 */
export const isNew = (place:Place) => standing !== place;
export function stand(place:Place) {
  standing = place;
  return () => {
    if (standing !== place) return;
    standing = undefined;
    lookAfter();
  };
}
let lost:ReturnType<typeof setTimeout> | undefined;
/** 那一处被删掉、翻页或移出画面后，没有地方接得住它，就让它回来。 */
function lookAfter() {
  clearTimeout(lost);
  lost = setTimeout(()=>{
    const { at, branch, hands } = useCompanion.getState();
    if (standing || !visible(useCompanion.getState(),at)) return;
    const hand = hands.find(v=>v.place === at);
    if (hand) leave(hand.key);
    else change(route=>({ ...drop(route,at === branch ? 'branch' : at), rest:HOME }));
  },1200);
}

/** 没露面时不补演，错过就错过了。悬浮在桌面时由浮窗接着做。 */
export function act(name:Act) {
  const { awake, pinned } = useCompanion.getState();
  if (awake && (standing || pinned)) useCompanion.setState({ cue:cueAct(name) });
}
/** 用户刚说的话里带着什么心情。发问时标题栏可能正在重建，几秒内露面仍会回应。 */
export function feel(value:Felt) {
  if (useCompanion.getState().awake) useCompanion.setState({ cue:felt(value) });
}

function arrive() {
  timer = bound = undefined;
  const state = useCompanion.getState();
  if (!state.awake || state.pinned) return;
  const next = destination(state);
  // 动作跟着位置走。对方还没露出来就先留着，看得见了再做。
  useCompanion.setState({ at:next.place, leaving:false, cue:next.act && cueAct(next.act) });
  lookAfter();
}

function travel() {
  const state = useCompanion.getState(), next = destination(state);
  if (next.place === state.at) {
    clearTimeout(timer);
    timer = bound = undefined;
    if (state.leaving) useCompanion.setState({ leaving:false });
    return;
  }
  if (timer !== undefined && bound === next.place) return;
  clearTimeout(timer);
  bound = next.place;
  // 手机继续打字或点走时，立即交还发送键，不留下能被误点的淡出画面。
  if (next.quick || (onPhone && state.at==='send') || calm()) return arrive();
  useCompanion.setState({ leaving:true });
  timer = setTimeout(arrive,OUT);
}

function change(edit:(route:Route)=>Partial<Route>) {
  const state = useCompanion.getState();
  if (!state.awake || state.pinned) return;
  const next = edit(state);
  if (!Object.keys(next).length) return;
  useCompanion.setState(next);
  travel();
}

/** 用户正在做的事，手离开就调 leave。给了时长会自己结束。 */
export function visit(key:string, next:Visit, ms?:number) {
  const { map, at, pinned } = useCompanion.getState();
  clearTimeout(expiry.get(key));
  expiry.delete(key);
  // 图谱收着时不凭空消失，在原位表示一下就好。
  if (next.act && (at === next.place || (pinned && !next.quick) || (!map && !next.away && next.place.startsWith('node:')))) act(next.act);
  change(route=>touch(route,key,next));
  if (ms) expiry.set(key,setTimeout(()=>leave(key), next.away && !map ? 1600 : ms));
}
export function leave(key:string) {
  clearTimeout(expiry.get(key));
  expiry.delete(key);
  change(route=>release(route,key));
}
/** 侧栏收起时来了新东西，去那里等着被点开。 */
export const wait = (...places:Place[]) => change(route=>enqueue(route,...places));
export const forget = (place:Place) => change(route=>drop(route,place));
export const waiting = () => useCompanion.getState().queue.flat();
export const choose = (place:Place) => change(route=>pick(route,place));
export const goHome = () => change(route=>route.rest === HOME ? {} : { rest:HOME });
/** 已经跟在图谱里时，换到当前节点。平时切换对话不离开原位。 */
export const follow = (place:Place) => change(route=>route.rest === HOME || route.rest === place ? {} : { rest:place });
export function show(map:boolean, rail:boolean) {
  change(route=>route.map === map && route.rail === rail ? {} : { map, rail, ...(map ? {} : { rest:HOME }) });
  lookAfter();
}
/** 点中一个预测方向。它正等在这里就算看过，否则跟过来。 */
export const chooseBranch = (place:Place) => choose(waiting().includes('branch') ? 'branch' : place);
/** 虚节点换了编号还是同一处，直接交接，不重演淡入淡出。 */
export function placeBranch(branch:Place) {
  const { at, branch:before, queue, hands } = useCompanion.getState();
  if (branch === before) return;
  if (at === before && queue[0]?.[0] === 'branch' && !hands.length) useCompanion.setState({ branch, at:branch });
  else change(()=>({ branch }));
}
/** 定位后在目标上冒出来。还在路上就等到了再做。 */
export function greet(name:Act) {
  setTimeout(()=>act(name), timer === undefined ? 0 : OUT+60);
}

const DWELL = 900;
let dwell:ReturnType<typeof setTimeout> | undefined;
/** 在发送键上停久了，它就过来当发送键。触屏没有悬停，不参与。 */
export const sendKey = {
  onPointerEnter(event:{ pointerType:string }) {
    if (event.pointerType !== 'mouse') return;
    clearTimeout(dwell);
    dwell = setTimeout(()=>visit('send',{place:'send'}),DWELL);
  },
  // 点完把指针留在原处读回答，不算在等它过来。移开再停下才重新计时。还在路上的也不必来了。
  onPointerDown() {
    clearTimeout(dwell);
    if (standing !== 'send') leave('send');
  },
  onPointerLeave() {
    clearTimeout(dwell);
    dwell = setTimeout(()=>leave('send'),200);
  },
  // 没有文字时按键不可点，点在它身上由外圈接住。
  onClick(event:{ target:unknown; currentTarget:unknown }) {
    if (event.target === event.currentTarget) shoo();
  },
};
/** 它正当着发送键时，点一下是请它回去。返回这一下有没有被它用掉。 */
export function shoo() {
  if (standing !== 'send' || !useCompanion.getState().hands.some(v=>v.key === 'send')) return false;
  leave('send');
  return true;
}
export const carry = (place:Place) => visit('hand',{ place, look:DROP, quick:true, act:'gasp' });
export const putDown = () => leave('hand');
