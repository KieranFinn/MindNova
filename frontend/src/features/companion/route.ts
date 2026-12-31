import type { Stage } from '../intent/lights';

/** 桌宠只有一个。这里只决定它该在哪，不碰画面。地点就是能接住它的那个位置的名字。 */
export type Place = string;
export const HOME = 'home';
/** 找正在接收拖放的位置，不指名某个节点。 */
export const DROP = '@drop';

// 只收有含义的动作，数字对应动作谱里的情绪与序号，后面是随之起伏的心情。答错只歪头，不难过。
export const acts = {
  hatch:[3,8,'喜5'], wave:[3,4,'喜3'], joy:[3,7,'喜7'], smile:[3,0,'喜3'], nod:[3,1,'喜4'],
  tilt:[1,1,'奇3'], wink:[6,4,'傲3'], peek:[1,7,'奇3'], gasp:[8,1,'惊2'],
} as const;
export type Act = keyof typeof acts;

export type Visit = {
  place:Place; act?:Act;
  /** 一直做着某件事时的神情，和灯的阶段共用。 */
  stage?:Stage;
  /** 看向哪个节点，或正在接收拖放的位置。 */
  look?:string;
  /** 目的地暂时看不见也要去。 */
  away?:boolean;
  /** 跟手的动作不等淡出。 */
  quick?:boolean;
};
export type Route = {
  /** 用户手上正在做的事。后来的先去，做完回到原来的地方。 */
  hands:(Visit & { key:string })[];
  /** 侧栏收起时到的新东西，同时长出来的算一批。先来先等，点开一批里的任意一个就去下一批。 */
  queue:Place[][];
  /** 没事时待的地方，原位或图谱里正看着的节点。 */
  rest:Place;
  /** 图谱此刻露着。 */
  map:boolean;
  /** 左栏此刻露着。 */
  rail:boolean;
  /** 新分支建议先落在入口按钮，展开后落在第一个虚节点。 */
  branch:Place;
};
export const start:Route = { hands:[], queue:[], rest:HOME, map:false, rail:false, branch:'branch' };

const inMap = (place:Place) => place.startsWith('node:');
/** 目的地所在的栏露着才算到了。收着时留到打开那一刻再现身。 */
export const visible = ({ map, rail }:Pick<Route,'map'|'rail'>, place:Place) =>
  inMap(place) || place === 'branch' ? map : place !== 'idea' || rail;
export function destination({ hands, queue, rest, map, branch }:Route):Visit {
  for (let i = hands.length-1; i >= 0; i--) if (map || hands[i].away || !inMap(hands[i].place)) return hands[i];
  if (queue.length) return { place:queue[0][0]==='branch' ? branch : queue[0][0], act:'wave' };
  return { place:map ? rest : HOME };
}

export function touch(route:Route, key:string, visit:Visit):Partial<Route> {
  const next = { ...visit, key }, index = route.hands.findIndex(v => v.key===key);
  return { hands:index < 0 ? [...route.hands,next] : route.hands.map((v,i) => i===index ? next : v) };
}
export const release = (route:Route, key:string):Partial<Route> =>
  route.hands.some(v => v.key===key) ? { hands:route.hands.filter(v => v.key!==key) } : {};
export const queued = ({ queue }:Pick<Route,'queue'>, place:Place) => queue.some(batch => batch.includes(place));
export function enqueue(route:Route, ...places:Place[]):Partial<Route> {
  const batch = places.filter(place => !queued(route,place));
  return batch.length ? { queue:[...route.queue,batch] } : {};
}
/** 其中一个自己消失了。同批还有别的就换到下一个上等，都没了这一批才离队。 */
export const drop = (route:Route, place:Place):Partial<Route> => queued(route,place)
  ? { queue:route.queue.map(batch => batch.filter(p => p!==place)).filter(batch => batch.length) } : {};
/** 点开等着的虚节点，这一批就算看过，不论排在第几，随后回原位。点其他节点则留在那里。 */
export const pick = (route:Route, place:Place):Partial<Route> => queued(route,place)
  ? { queue:route.queue.filter(batch => !batch.includes(place)), rest:HOME } : { rest:place };
