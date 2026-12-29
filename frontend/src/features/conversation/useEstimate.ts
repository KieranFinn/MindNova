import { useEffect, useRef, useState } from 'react';
import { estimateContext } from '../../shared/api';
import { useModelRevision } from '../../shared/modelRevision';
import { watchStudy } from '../../shared/studySelection';
import type { ContextEstimate, FigureIntent } from '../../shared/types';

const PAUSE_MS = 350;

interface Readout {
  nodeId:string; model:number; intent?:FigureIntent;
  question:string; version:string; change:number; estimate:ContextEstimate;
}

/** 估算与正文共用一次只读请求。打字停下后合并更新，换节点、权限或模型时立即隔离旧结果。 */
export function useEstimate(nodeId:string, question:string, version?:string, intent?:FigureIntent, open=false) {
  const [found, setFound] = useState<Readout | null>();
  const [change, revise] = useState(0);
  const [refresh, update] = useState(0);
  useEffect(() => watchStudy(() => revise(value => value + 1), 'mindnova:selection'), []);
  useEffect(() => {
    if (!open) return;
    let pending:ReturnType<typeof setTimeout>;
    const request = () => {
      clearTimeout(pending);
      pending = setTimeout(() => update(value => value + 1), 160);
    };
    const reviewed = (event:Event) => {
      if ((event as CustomEvent).detail === nodeId) request();
    };
    window.addEventListener('mindnova:node-reviewed', reviewed);
    window.addEventListener('mindnova:inference-changed', request);
    return () => {
      clearTimeout(pending);
      window.removeEventListener('mindnova:node-reviewed', reviewed);
      window.removeEventListener('mindnova:inference-changed', request);
    };
  }, [nodeId, open]);
  const computed = useRef('');
  const model = useModelRevision();
  const same = found && found.nodeId === nodeId && found.model === model && found.intent === intent;
  const current = same && found.change === change && found.version === version && found.question === question;
  useEffect(() => {
    if (!open || !current || !found.estimate.preview?.runs?.some(run=>run.status === 'running')) return;
    const timer = setTimeout(() => update(n => n + 1), 1500);
    return () => clearTimeout(timer);
  }, [found, current, open]);
  useEffect(() => {
    if (!version) return;
    const key = JSON.stringify([nodeId,version,model,change,intent,open,refresh]);
    const typing = computed.current === key;
    computed.current = key;
    if (!open && current) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      estimateContext(nodeId, question, controller.signal, intent, open).then(
        estimate => {
          if (!controller.signal.aborted) setFound({nodeId,model,intent,question,version,change,estimate});
        },
        () => { if (!controller.signal.aborted) setFound(null); },
      );
    }, typing ? PAUSE_MS : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [nodeId, question, version, model, intent, change, open, refresh]);
  if (!found) return found;
  if (!same || change !== found.change) return;
  if (current || !found.estimate.preview) return found.estimate;
  return {...found.estimate, preview:undefined};
}
