import { ApiError, generate, request } from './core.ts';

type Illustration = {
  regionId: string; messageId: string; revision: string; modelVersion: number;
};

export interface IllustrationRun {
  id: string; nodeId: string; messageId: string; revision: string; variant: 'studio';
  model: string; firstMs: number | null; totalMs: number; outputBytes: number; tokens: number | null;
}
export type WebDiagram = IllustrationRun & { html: string };
const runs = (node: string) => '/nodes/' + encodeURIComponent(node) + '/illustration-runs';
const scope = (region: string) => '?regionId=' + encodeURIComponent(region);
export const illustrationRuns = (node: string, region: string, signal: AbortSignal) =>
  request<IllustrationRun[]>(runs(node) + scope(region), 'GET', undefined, signal);
export const readWebDiagram = (node: string, region: string, id: string, signal?: AbortSignal) =>
  request<WebDiagram>(runs(node) + '/' + encodeURIComponent(id) + scope(region), 'GET', undefined, signal);

export function drawWebDiagram(node: string, options: Illustration, signal: AbortSignal) {
  return generate<WebDiagram>('/nodes/' + encodeURIComponent(node) + '/illustrations/studio', options, signal, {
    again: async id => {
      if (!id) throw new ApiError('请重新读取网页图解。', 409, 'operation_committed');
      const saved = await readWebDiagram(node, options.regionId, id);
      if (saved.messageId !== options.messageId || saved.revision !== options.revision || saved.variant !== 'studio')
        throw new ApiError('请重新读取网页图解。', 409, 'operation_committed');
      return saved;
    },
  });
}

export type Point = {position:number; fields:string[]; look:string; why:string};
export type StudioNote = Point & {
  requestId:string; kind:'review'|'prediction'|'checkpoint';
  practiceId?:string; questionId?:string; question?:string; chosen?:string; expected?:string; reason?:string;
};
const notes = (run:IllustrationRun,region:string) => runs(run.nodeId)+'/'+encodeURIComponent(run.id)+'/notes'+scope(region);
export const readNotes=(run:IllustrationRun,region:string,signal:AbortSignal)=>
  request<StudioNote[]>(notes(run,region),'GET',undefined,signal);
export const saveNote=(run:IllustrationRun,region:string,note:StudioNote)=>
  request<StudioNote>(notes(run,region),'POST',note);
