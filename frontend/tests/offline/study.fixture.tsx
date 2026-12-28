/** 只在无服务的隔离页面中运行。任何未预期请求都会失败。 */
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { createStore, useStore } from 'zustand';
import { useAppStore } from '../../src/shared/store';
import { watchMotion } from '../../src/shared/motion';
import { KnowledgeCards } from '../../src/features/analysis/KnowledgeCards';
import { PracticeBook } from '../../src/features/practice/book';
import { usePractice } from '../../src/features/practice/usePractice';
import { AnalysisSettings } from '../../src/features/analysis/AnalysisAccess';
import { StudyDisclosure, useStudyPolicy } from '../../src/features/conversation/StudyDisclosure';
import { renderPractice } from '../../src/features/practice/render';
import { apply, blank } from '../../src/features/practice/model';
import { useInspiration } from '../../src/features/inspiration/useInspiration';
import { CapsuleList } from '../../src/features/capsule/CapsuleList';
import { IdeaNote } from '../../src/features/inspiration/Idea';
import { CaseLibrary } from '../../src/features/practice/cases';
import { FigureLibrary, FigureSession } from '../../src/features/interactive/library';
import { CaseViews } from '../../src/features/practice/CaseViews';
import { FigureContext } from '../../src/features/interactive/conversation';
import '../../src/styles/tokens.css';
import '../../src/styles/base.css';
import '../../src/styles/tools.css';
import '../../src/styles/capsule.css';
import '../../src/styles/motion.css';
import '../../src/features/practice/practice.css';

watchMotion(document);
const empty = () => {};
const yes = () => true;
const samples = ['判断初始值','合并增量','比较剩余量','检查单位','变化后的比例'];
const deck = {id:'p',nodeId:'n',messageId:'m',sourceRevision:'rev',number:1,revision:1,title:'库存与变化',items:samples.map((topic,i) => ({
  id:'item-'+i,version:1,topic,mode:i?'迁移':'巩固',prompt:'仓库原有 '+(10+i)+' 箱货物，新到两箱。现在有多少箱？',clue:'新到两箱',
  correct:1,options:['再减两箱','再加两箱','数量不变'].map((text,j)=>({id:'opt'+i+j,version:1,text,
    why:['货物入库，库存应当增加。','新到的两箱要加入原先的数量。','忽略了新入库的数量。'][j]})),
}))};
const cards = Array.from({length:50},(_,i)=>({
  id:'c'+i,nodeId:'n',sourceMessageId:'m',content:(samples[i%5]+' · 记录 '+(i+1))+'，先核对范围，再做计算。',version:1,
}));
const units = cards.map(c=>({id:c.id,version:1,nodeId:'n',kind:'规则',claim:c.content,cardIds:[c.id],locked:false,
  conditions:['计量单位一致'],boundaries:[],examples:[],change:'从当前回答整理',
  sources:[{nodeId:'n',messageId:'m',cardVersion:1}],relations:[],links:[],evidenceSeqs:[]}));
const evidence = [{seq:1,label:'第 1 题 · 首次独立答对'},{seq:2,label:'第 2 题 · 首次独立答对'}];
const observation = {token:'a'.repeat(32),topic:'合并增量',messageId:'m',state:'transfer',rejected:false,
  observed:'两道新题都首次独立答对。',inference:'可以试一种新情境。',check:'先预测，再核对。',evidence,counter:[]};
const candidate = {token:observation.token,title:'换个条件还成立吗？',prompt:'能换个条件让我预测吗？',why:observation.observed,
  check:observation.check,kind:'transfer',expiresAt:new Date(Date.now()+100000).toISOString(),evidence};
const node = {id:'n',title:'库存与变化',regionId:'r',rounds:2};
const log = [], replay = [];
const drafts = createStore<Record<string,string>>(()=>({}));
const proposals = [];
const walk = {given:'原有两箱，增加一箱',aim:'求总数',review:'已核对',changes:[],
  steps:['两箱','增加'].map((clue,node)=>({clue,node,why:'核对信息',result:'三箱',reject:[{label:'忽略',reason:'信息有用'}]}))};
const book = new FigureLibrary('n','r');
const views = [0,1].map(i=>new FigureSession({id:'f'+i,framework:'k'+i,nodeId:'n',version:1,revision:1,
  anchors:[{messageId:'m',slot:i,version:1}],state:{},spec:{kind:'flow',title:'库存',nodes:['开始','合计'],edges:[[0,1]],walk}},empty));
book.attached = ()=>views.map((session,slot)=>({session,slot}));
const cases = new CaseLibrary(book);
const exercises = new PracticeBook('n','r');
let row = {...deck,...blank(deck.items)};
const receive = update => {
  row={...row,...update,revision:row.revision+1};
  exercises.read(row).receive(row);
};
function PracticeEntry(){
  const article = usePractice({id:'m',revision:'rev',nodeId:'n'},false);
  return <>{article.trigger}{article.status}{article.content}</>;
}
function Consent({region}) {
  const settings=useStudyPolicy('n',region);
  const part={kind:'study',count:1,studySeqs:[3],studyDetails:[JSON.stringify({题目:'合并增量',选择:'增加两箱',解析:['原有十箱','现有十二箱']})]};
  return <StudyDisclosure nodeId="n" part={part} settings={settings}/>;
}

const links = views.flatMap((v,j)=>[0,1].map(question=>({
  id:'case'+j+question,practiceId:'p',question,questionId:deck.items[question].id,figureId:'f'+j,framework:'k'+j,
  walk,targets:j===1 ? {['opt'+question+'0']:1} : {},state:{},revision:1,
})));
window.addEventListener('mindnova:replay',e=>replay.push(e.detail.seq));
window.fetch = async (path,init={}) => {
  log.push([path,init.method,init.body && JSON.parse(init.body)]);
  const url = path.split('?')[0];
  let body;
  if (url.endsWith('/study')) body={regionId:'r',modelVersion:1,suggestCards:true,hasStudy:true,chat:true,receiver:'离线测试'};
  else if (url.endsWith('/reflection')) body={enabled:true,observe:true,through:2,observations:[observation]};
  else if (url.endsWith('/inspiration')) body={enabled:true,through:2,candidate};
  else if (url.endsWith('/units')) body={schemaVersion:1,units};
  else if (url.endsWith('/proposals')) body=proposals;
  else if (url.includes('/proposals/')) {
    const index=proposals.findIndex(p=>url.endsWith('/'+p.id));
    if (index<0 || init.method!=='POST') throw new Error('候选已处理');
    proposals.splice(index,1);
    body={status:'ok'};
  }
  else if (url.endsWith('/knowledge')) body=path.includes('?')?cards.slice(5,7):cards;
  else if (url.endsWith('/coverage')) body=[{
    practiceId:row.id,number:1,answered:[],pendingLinked:row.disputed.length?0:2,pendingGaps:row.disputed.length?0:3,
  }];
  else if (url.endsWith('/practices') && init.method==='GET') body=[];
  else if (url.endsWith('/cases')) body=links;
  else if (url.endsWith('/open')) body={status:'ok'};
  else if (url.includes('/cases/')) body={revision:JSON.parse(init.body).revision+1};
  else if (url.endsWith('/editions')) body=[{...cards[0],origin:'edit'}];
  else throw new Error('未预期的接口');
  return Response.json(body);
};
const mount = createRoot(document.getElementById('root'));
const practice = document.getElementById('practice');
let progress = blank(deck.items), picks=0, focusCount=0;
function render(animate=false, options={}) {
  renderPractice(practice,deck,progress,change=>{
    progress=apply(deck.items,progress,change);
    if (change.type==='pick') picks++;
    render(true);
  },animate,{scope:'p',allowDispute:true,...options});
}
function Preview({count=1}) {
  const capsules=Array.from({length:count},(_,i)=>({id:'real'+i,title:'正式胶囊 '+(i+1),createdAt:new Date().toISOString()}));
  const draft = useStore(drafts,state=>state.n ?? '');
  const set = value=>drafts.setState({n:value});
  const current = useInspiration({node,regionId:'r',drafts,answer:'m',paused:false,focus:()=>focusCount++,
    setDraft:(_,text)=>set(text),canPrefill:yes});
  return <div className="app-shell">
    <aside className="left-sidebar" style={{width:260,height:'calc(100dvh - 120px)'}}>
      <CapsuleList regions={[]} capsules={capsules} activeNodeId={null} generating={new Set()} inspiration={current}
        drag={{guard:empty,justDragged:()=>false}} actions={{drag:{}}} waiting={false} onAsk={empty} onOpen={empty} onDelete={empty} />
    </aside>
    <div className="conversation-seat">
      {current.preview && <IdeaNote preview={current.preview}/>}
      {current.preview && !current.preview.filled && <button onClick={current.preview.complete}>补全</button>}
      <textarea aria-label="草稿" value={draft} onChange={e=>{current.preview?.typed(e.target.value); set(e.target.value);}} />
    </div>
  </div>;
}
const current = () => cases.focus('m');
Object.assign(window,{ui:{
  log,replay,render,picks:()=>picks,focusCount:()=>focusCount,
  scope:(region,version)=>flushSync(()=>mount.render(
    <AnalysisSettings.Provider value={version==null?null:{version,provider:'fake',model:'offline'}}>
      <Consent region={region}/>
    </AnalysisSettings.Provider>)),
  pending:()=>render(false,{pending:0}),commit:()=>{progress=apply(deck.items,progress,{type:'pick',choice:0});render(true);},
  async article(){
    await exercises.load();
    mount.render(<AnalysisSettings.Provider value={{version:1,provider:'fake',model:'offline'}}>
      <FigureContext.Provider value={{book,practice:exercises,cases,held:false,ask:empty}}>
        <PracticeEntry/>
      </FigureContext.Provider>
    </AnalysisSettings.Provider>);
  },
  async attach(){
    book.get().known.add('m');
    exercises.attach(row);
  },
  replayRow:action=>receive(action==='disputed'?{disputed:row.orders[0]}:apply(row.items,row,{type:action})),
  more(){
    proposals.push(...['一','二'].map(n=>({id:'p'+n.charCodeAt(0),kind:'new',content:'待确认内容'+n,messageId:'m'})));
    const shared = {practiceId:'p',messageId:'m',figureVersion:1,status:'available',caseStep:0};
    units[0].links=[
      {...shared,questionId:'item-0',number:1,answerSeq:1,evidenceSeq:1},
      {...shared,questionId:'item-1',number:2,answerSeq:2,evidenceSeq:3},
    ];
  },
  replaceDraft:text=>drafts.setState({n:text}),
  duplicateEvidence:()=>{candidate.evidence = [evidence[0],evidence[0]];},
  knowledge:()=>mount.render(<AnalysisSettings.Provider value={{version:1,provider:'fake',model:'offline'}}>
    <KnowledgeCards nodeId="n" nodes={{n:node}} sourceMessageId={null} onNavigate={empty} onChanged={empty}/>
  </AnalysisSettings.Provider>),
  preview:(count=1)=>{useAppStore.setState({activeNodeId:'n',activeRegionId:'r'});mount.render(<Preview count={count}/>);},
  async views(){
    const row={...deck,...progress}; await cases.load(row);
    const redraw=()=>mount.render(<FigureContext.Provider value={{cases,book}}>
      <div className="figure-body">{current() && <CaseViews messageId="m" source={current().active.source} choice={current()}/>}</div>
    </FigureContext.Provider>);
    cases.subscribe(redraw);
    cases.show(row,0,0,1,'explicit');
    const first=current().active;
    cases.show(row,1,1,2,'explicit');
    const second=current().active;
    cases.show(row,0,0,1,'explicit');
    return [first.row.id,first.get().state.tour.index,second.row.id,second.get().state.tour.index,first===current().active];
  },
  active:()=>current()?.active.row.id,
}});
