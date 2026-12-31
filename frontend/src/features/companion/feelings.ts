/** 用户这句话流露的心情，本机模型和字面判断共用。 */
export const feelings = ['calm','glad','thanks','proud','curious','puzzled','rushed','sad','angry','tired','surprised'] as const;
export type Feeling = typeof feelings[number];
export type Felt = { feeling:Feeling; level:1|2|3 };

/** 桌宠怎样回应，由轻到重。它陪着用户，不照搬对方的情绪：难过时凑过来，被埋怨时不好意思，不还嘴。 */
export const effects:Record<Feeling,[string,string,string]> = {
  calm:['思3奇2','思3奇2','思3奇2'],
  glad:['喜4','喜6','兴7喜5'],
  thanks:['喜4','羞5喜3','羞7爱4'],
  proud:['喜5','傲6喜4','兴8傲5'],
  curious:['奇4','奇6','奇8'],
  puzzled:['思4奇2','思6奇3','思8奇3'],
  rushed:['思4','惊4思3','惊6思4'],
  // 取轻的一头：注视、依偎、陪着叹气，不在人难过时抛媚眼或背过身去。
  sad:['爱2','爱3','哀4爱2'],
  angry:['羞4','羞6惊3','惊7羞5'],
  tired:['困4','困6','困8'],
  surprised:['奇5','惊5','惊7'],
};

// 只收几乎不会误会的说法，靠前的优先。拿不准的交给本机模型，没有模型就当平静。
const signs:[Feeling,RegExp][] = [
  ['angry',/气死|烦死|垃圾回答|什么垃圾|离谱|真的?服了|说了(多少|几|好几)遍|你?又(答|说|编)错|别废话|废话了/],
  ['rushed',/来不及了|快点快点|快点.{0,6}(交|到|开始)|救命|救救我|急死|好紧张|怎么办.?怎么办/],
  ['sad',/^唉|好难受|想哭|难过死|我好难过|心情(很|好|特别|真)?(差|糟|不好)|我(是不是|真的?|好像)?(太|好|很)(笨|蠢|没用|失败)|学不会|不想学了|考砸|挂科/],
  ['tired',/好(困|累)(?!难)|(?<![积连劳])累(了|死)|困(了|死)|睁不开|转不动了|想睡/],
  ['proud',/(我|终于|居然).{0,8}(对|出来|搞定|想通|学会|看懂|弄懂|做到)了|全对/],
  ['thanks',/谢谢|多谢|谢啦|谢了|感谢(你|[！!～~]|$)|帮大忙|辛苦(啦|了)|thank (you|u)|thanks|thx/i],
  ['glad',/哈哈|嘻嘻|太(棒|好)了|好开心|好耶|^耶|心情(真|很|特别)?好|[😀-😆🤣😊🥳🎉]/u],
  ['puzzled',/没(看|听|太|搞|弄|完全)?(懂|明白)|(看|听|搞|弄)不(懂|明白)|不太(懂|明白)|有点(晕|绕|懵|乱)|糊涂|没跟上|跟不上|confused|don't (get|understand)/i],
  ['surprised',/天哪|我的天|不会吧|卧槽|真的假的|居然|\b(wow|omg)\b/i],
  ['curious',/好奇(?!心)|有意思|好玩/],
];
/** 先看字面。引号、书名号和代码里的不是在说自己，长文多半是材料，也不猜。 */
export function glance(text:string):Felt | undefined {
  const said = text.replace(/```[\s\S]*?(```|$)|`[^`]*`|“[^”]*”|"[^"]*"|「[^」]*」|《[^》]*》/g,'').trim();
  if (!said || said.length > 80) return;
  const feeling = signs.find(([,sign])=>sign.test(said))?.[0];
  if (!feeling) return;
  const strong = /[!！]{2}|死(了|我)|(?<![不没])太|超|特别/.test(said), faint = /有点|一点|稍微/.test(said);
  return { feeling, level:faint ? 1 : strong ? 3 : 2 };
}
/** 本机模型的答复只认约定好的几种，其余当没看出来。 */
export function understood(value:{ feeling?:unknown; level?:unknown } | undefined):Felt | undefined {
  const feeling = feelings.find(name=>name === value?.feeling), level = value?.level;
  return feeling && (level === 1 || level === 2 || level === 3) ? { feeling, level } : undefined;
}
