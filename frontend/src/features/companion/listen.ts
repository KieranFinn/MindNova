import { useEffect, useRef } from 'react';
import type { AppModel } from '../../app/useApp';
import { request } from '../../shared/api/core';
import { calm } from '../../shared/motion';
import { spareModel } from '../intent/preferences';
import { glance, understood } from './feelings';
import { feel } from './roam';

/** 等不到这么久就算了，过后再回应反而奇怪。首次载入模型较慢，可能会错过一次。 */
const PATIENCE = 6000;

/** 每发出一问，感知一次说话人的心情。先看字面，看不出再问一次本机模型。
 *  不等它就发送，不改问题，不保存，也从不发给 API。重试和切换对话不算新的一问。 */
export function useListening({chat,settings}:AppModel) {
  const heard = useRef<Set<string>>();
  const {streams} = chat;
  useEffect(()=>{
    const first = !heard.current, known = heard.current ??= new Set();
    for (const {requestId,status,prompt} of Object.values(streams)) {
      if (status !== 'generating' || known.has(requestId)) continue;
      known.add(requestId);
      if (known.size > 64) known.delete(known.values().next().value!);
      if (!first && !calm()) void listen(prompt);
    }
  },[streams]);

  async function listen(text:string) {
    const plain = glance(text);
    // 看不出来时先想一想，等模型说了再换表情。
    feel(plain ?? {feeling:'calm',level:1});
    const spare = plain ? undefined : spareModel(settings);
    if (!spare) return;
    try {
      const answer = await request<{feeling?:string; level?:number}>('/companion/feeling','POST',
        {text:text.slice(0,2000),...spare},AbortSignal.timeout(PATIENCE));
      const later = understood(answer);
      if (later && later.feeling !== 'calm') feel(later);
    } catch { /* 桌宠没听懂不影响任何事。 */ }
  }
}
