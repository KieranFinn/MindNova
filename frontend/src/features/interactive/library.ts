import { errorText } from '../../shared/api/core';
import { illustrationRuns, type IllustrationRun } from '../../shared/api/figures';
import { Changes } from './changes';

export type Review = {run:string; practiceId:string; questionId:string; prompt:string; reason:string; wrong:boolean; back:()=>void};

export class StudioBook extends Changes {
  private pending?:Review;
  private anchors=new Map<string,HTMLElement>();
  attach=(id:string,node:HTMLElement|null)=>{
    if (node) this.anchors.set(id,node);
    else this.anchors.delete(id);
  };
  reveal=(id:string)=>this.anchors.get(id)?.scrollIntoView({block:'start'});
  review = (item?:Review) => {this.pending=item;this.changed();};
  reviewing = (run:string) => this.pending?.run===run ? this.pending : undefined;
  private request?: AbortController;
  private entries?: Map<string, IllustrationRun>;
  private error = '';
  constructor(readonly nodeId:string, readonly regionId:string) { super(); }
  get = (messageId:string) => this.error || (this.entries ? this.entries.get(messageId) : null);
  load = async () => {
    this.request?.abort();
    const request = new AbortController();
    this.request = request;
    try {
      const rows = await illustrationRuns(this.nodeId,this.regionId,request.signal);
      if (request.signal.aborted) return;
      this.entries = new Map(rows.map(row=>[row.messageId,row]));
      this.error = '';
    } catch (cause) {
      if (request.signal.aborted) return;
      this.error = errorText(cause,'暂时无法读取图解。');
    }
    this.changed();
  };
  close = () => this.request?.abort();
}
