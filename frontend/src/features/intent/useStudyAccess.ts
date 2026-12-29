import { useEffect, useRef } from 'react';
import { verifyStudySource, type StudySource } from '../../shared/api/intent';
import { watchStudy } from '../../shared/studySelection';
import { useEvent } from '../../shared/useEvent';
import { useRead } from '../../shared/useRead';

/** 恢复现场时只查读权限。输入中的手写内容独立保留，不作为查询材料。 */
export function useStudyAccess(version:number, localRevision:string|undefined, ...items:(StudySource|undefined)[]) {
  const sources = new Map<string,StudySource>();
  for (const item of items) if (item) sources.set(item.proof,item);
  const scope = sources.size && localRevision ? JSON.stringify([...sources.values()]) : '';
  const {data,retry} = useRead([version,localRevision,scope], async signal => {
    return new Map(await Promise.all([...sources.values()].map(async source => [
      source.proof, localRevision ? await verifyStudySource(source,version,localRevision,signal) : false,
    ] as const)));
  }, '未能确认学习参考权限', !scope);
  useEffect(() => {
    if (scope) return watchStudy(retry,'focus');
  },[scope,retry]);
  const checked = (source?:StudySource) => !source || data?.get(source.proof) === true;
  checked.changed = (source?:StudySource) => {
    const result = source && data?.get(source.proof);
    return result && typeof result === 'object' ? result.changed : undefined;
  };
  return checked;
}

/** 每次保存立即重读本机证据；连续作答只给最后一个获准版本排队，不轮询、不在重绘时重试。 */
export function useStudyRefresh(stamp:string|undefined, run:(stamp:string)=>void) {
  const refresh = useEvent(run);
  const previous = useRef<string>();
  useEffect(() => {
    if (!stamp || stamp === previous.current) return;
    const idle = window.setTimeout(() => {
      previous.current = stamp;
      refresh(stamp);
    }, 300);
    return () => window.clearTimeout(idle);
  }, [stamp,refresh]);
}
