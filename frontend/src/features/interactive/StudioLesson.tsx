import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { readNotes, saveNote, type Point, type StudioNote, type IllustrationRun } from '../../shared/api/figures';
import { useConnection } from './conversation';
import { useEvent } from '../../shared/useEvent';

export type LessonRef={row:IllustrationRun; region:string; ask?:(text:string)=>void};
type Quiz={question:string;options:string[];reasons:string[];correct:number};
type Snapshot=Point & {quiz?:Quiz};
const clip=(v:unknown,n:number)=>typeof v==='string' ? v.trim().slice(0,n) : '';
function snapshot(data:Record<string,unknown>):Snapshot|undefined {
  const {position,fields}=data;
  if (typeof position!=='number'||!Number.isFinite(position)||position<0||position>100000||
    !Array.isArray(fields)||fields.length>16||fields.some(v=>typeof v!=='string'||v.length>256)) return;
  const result:Snapshot={position,fields,look:clip(data.look,180)||'第 '+(Math.floor(position)+1)+' 步',why:clip(data.why,420)};
  const q=data.quiz as Quiz|undefined;
  if (q && clip(q.question,200) && Array.isArray(q.options) && q.options.length>=2 && q.options.length<=4 &&
      Number.isInteger(q.correct) && q.correct>=0 && q.correct<q.options.length &&
      Array.isArray(q.reasons) && q.reasons.length===q.options.length) {
    const options=q.options.map(v=>clip(v,160)), reasons=q.reasons.map(v=>clip(v,420));
    if (options.every(Boolean) && reasons.every(Boolean) && new Set(options).size===options.length)
      result.quiz={question:clip(q.question,200),options,reasons,correct:q.correct};
  }
  return result;
}
const anchor=({position,fields,look,why}:Point):Point=>({position,fields,look,why});
const step=(point:Point)=>'第 '+(Math.floor(point.position)+1)+' 步';
const merge=(a:StudioNote[],b:StudioNote[])=>[...a,...b.filter(v=>!a.some(w=>w.requestId===v.requestId))];

export function StudioLesson({row,region,ask,frame,pageKey}:LessonRef & {frame:RefObject<HTMLIFrameElement>;pageKey:string}) {
  const {book,held}=useConnection();
  const review=useSyncExternalStore(book.subscribe,()=>book.reviewing(row.id));
  const [live,show]=useState<Snapshot>();
  const [test,quiz]=useState<Snapshot>();
  const [answer,pick]=useState<number>();
  const [notes,update]=useState<StudioNote[]>([]);
  const [read,loaded]=useState(false);
  const [error,warn]=useState('');
  const [busy,writing]=useState(false);
  const [compare,select]=useState<Point>();
  const restored=useRef<typeof review>();
  const command=useEvent((action:string,target?:Point)=>{
    frame.current?.contentWindow?.postMessage({channel:'mindnova-lesson-control',key:pageKey,action,
      position:target?.position,fields:target?.fields},'*');
  });
  useEffect(()=>{
    const controller=new AbortController();
    const listen=(event:MessageEvent)=>{
      if (!frame.current || event.source!==frame.current.contentWindow ||
          (event.origin && !['null','mindnova-preview://isolated'].includes(event.origin)) ||
          event.data?.channel!=='mindnova-lesson' || event.data.key!==pageKey) return;
      const next=snapshot(event.data);
      if (next) show(next);
    };
    window.addEventListener('message',listen);
    command('read');
    void readNotes(row,region,controller.signal).then(rows=>{
      if (!controller.signal.aborted) {update(current=>merge(current,rows));loaded(true);}
    }).catch(()=>{if (!controller.signal.aborted) warn('复看记录读取失败，请重新打开图解。');});
    return ()=>{controller.abort();window.removeEventListener('message',listen);};
  },[frame,pageKey,command,row.id,region]);
  const link=review && notes.find(n=>n.kind==='review' && n.questionId===review.questionId && n.practiceId===review.practiceId);
  useEffect(()=>{
    if (!review || !live || !read || restored.current===review) return;
    restored.current=review;
    quiz(undefined);
    if (link) command('seek',link);
    else command('pause');
  },[review,live,read,command,link]);
  if (!live) return null;
  async function save(data:Omit<StudioNote,'requestId'>) {
    if (busy || held) return;
    writing(true);
    warn('');
    try {
      const note=await saveNote(row,region,{...data,requestId:crypto.randomUUID()});
      update(current=>merge([note],current));
    } catch {warn('这一步未保存，请检查回答和练习是否仍在。');}
    finally {writing(false);}
  }
  function recall(target:Point,play=false) {
    quiz(undefined);
    command(play?'play':'seek',target);
  }
  const q=test?.quiz;
  return <section className="studio-lesson" aria-label="图解学习">
    {review && <div><strong>{review.wrong?'错题复看':'复看练习'} · {review.prompt}</strong>
      <div>{review.reason}</div>
      {link && <button className="text-button" onClick={()=>recall(link,true)}>重播关联步骤</button>}
      <button className="text-button" disabled={busy||held||!read} onClick={()=>{
        command('seek',live);
        void save({...anchor(live),kind:'review',questionId:review.questionId,practiceId:review.practiceId});
      }}>{link?'改为当前步骤':'关联当前步骤'}</button>
      <button className="text-button" onClick={()=>{
        book.review();
        review.back();
      }}>回到练习</button>
    </div>}
    {test && q ? <div>
      <strong>{q.question}</strong>
      <div>{q.options.map((option,i)=><button key={i} type="button" className="text-button" disabled={answer!==undefined||busy||held}
        onClick={()=>{
          pick(i);
          void save({...anchor(test),kind:'prediction',chosen:option,expected:q.options[q.correct],question:q.question,reason:q.reasons[i]});
        }}>{option}</button>)}</div>
      {answer!==undefined && <div role="status">
        {answer===q.correct?'猜对了。':'再想一想。'}{q.reasons[answer]}
        {answer!==q.correct && <> 应选「{q.options[q.correct]}」。<button className="text-button" onClick={()=>pick(undefined)}>再猜一次</button></>}
        <button className="text-button" onClick={()=>recall(test,true)}>播放验证</button>
      </div>}
      <button className="text-button" onClick={()=>quiz(undefined)}>收起</button>
    </div> : <div>
      {live.quiz && !held && <button className="text-button" onClick={()=>{command('seek',live);pick(undefined);quiz(live);}}>先猜一下</button>}
      {!held && <button className="text-button" disabled={busy} onClick={()=>{
        command('seek',live);
        void save({...anchor(live),kind:'checkpoint'});
      }}>记住这步</button>}
      {ask && <button className="text-button" onClick={()=>{
        command('seek',live);
        ask('图解'+step(live)+'「'+live.look+'」'+(live.fields.length?'（参数 '+live.fields.join('，')+'）':'')+'，为什么会这样？请从基础讲起。');
      }}>问这一步</button>}
    </div>}
    {compare && <div>对照 · {step(compare)} {compare.look}　{compare.fields.join(' / ')}<br/>
      当前 · {step(live)} {live.look}　{live.fields.join(' / ')}
      <button className="text-button" onClick={()=>{select(live);recall(compare);}}>切换对照</button>
      <button className="text-button" onClick={()=>select(undefined)}>结束对照</button>
    </div>}
    {notes.length>0 && <details><summary>复看 · {notes.length}</summary>
      {notes.map(n=><div key={n.requestId}>
        <button className="text-button" onClick={()=>recall(n)}>{step(n)} · {n.kind==='review'?'练习 · ':''}{n.look}</button>
        <button className="text-button" onClick={()=>select(n)}>对照</button>
        {n.question && <div>{n.question}　选择「{n.chosen}」 · {n.reason}　答案「{n.expected}」</div>}
      </div>)}
    </details>}
    {error && <div role="alert">{error}</div>}
  </section>;
}
