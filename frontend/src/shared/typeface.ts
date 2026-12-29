import { preferences } from './preferences';
import { decodeFont, inspectFont, listFonts, storeFont, type FontEntry } from './fontLibrary';
import { macFontFamilies } from './shell';

const key='mindnova.typeface.v1';
const emit=new Set<()=>void>();
const family=(id:string)=>id.startsWith('system-') ? id.slice(7) : '';
const safe=(name:string)=>!!name && name.length<=120 && !/["\\\u0000-\u001f\u007f]/u.test(name);
interface Catalog {
  active:string; busy:boolean; message:string; files:FontEntry[]; system:FontEntry[];
}
let data:Catalog={active:'',busy:false,message:'',files:[],system:[]};
let page:Document, attached:FontFace|undefined, change=0;

export const currentFont=()=>data;
export function watchFonts(listener:()=>void) {
  emit.add(listener);
  return ()=>{ emit.delete(listener); };
}

function set(patch:Partial<Catalog>) {
  data={...data,...patch};
  for(const fn of emit)fn();
}

function apply(id:string, face?:FontFace) {
  const name=face?.family ?? family(id);
  if (id && !safe(name)) throw new Error('字体名称不可用');
  if (face) page.fonts.add(face);
  const body=page.body;
  if (id) {
    body.style.setProperty('--chosen-font','"'+name+'"');
    body.dataset.typeface=id;
    preferences.setItem(key,id);
  } else {
    body.style.removeProperty('--chosen-font');
    delete body.dataset.typeface;
    preferences.removeItem(key);
  }
  body.toggleAttribute('data-font-file',!!face);
  if (attached && attached!==face) page.fonts.delete(attached);
  attached=face;
  set({active:id,busy:false,message:''});
}

export function restoreFont(owner:Document) {
  page=owner;
  const id=preferences.getItem(key);
  if (id) void chooseFont(id,true);
}

export async function chooseFont(id:string, restoring=false) {
  const version=++change;
  set({busy:true,message:''});
  try {
    const face=!id || family(id) ? undefined : await decodeFont(id);
    if (version===change) apply(id,face);
  } catch {
    if (version!==change) return;
    if (restoring) apply('');
    set({busy:false,message:restoring?'上次使用的字体不可用，已恢复默认。':'字体加载失败，保留当前字体。'});
  }
}

let refresh=0;
export async function readCatalog() {
  const serial=++refresh;
  const [files,system]=await Promise.allSettled([listFonts(), macFontFamilies()]);
  if (serial!==refresh) return;
  if (files.status==='fulfilled') set({files:files.value});
  if (system.status==='fulfilled') {
    const rows=system.value.filter(row=>safe(row.name)).map(({name,title})=>({
      id:'system-'+name,title:title===name ? title : title+' · '+name,
    }));
    set({system:rows});
  }
  if(files.status==='rejected' || system.status==='rejected') set({message:'部分本机字体未能读取，仍可恢复默认。'});
}

export async function importFont(file:File) {
  if (data.busy) return;
  const version=++change;
  set({busy:true,message:''});
  try {
    const {entry,data:bytes,face}=await inspectFont(file);
    if(version!==change)return;
    const known=data.files.find(f=>f.id===entry.id);
    const next=known ?? entry;
    if(!known && data.files.some(f=>f.title===next.title))next.title+=' · '+entry.id.slice(5,11);
    await storeFont(next,bytes);
    if(version!==change)return;
    apply(next.id,face);
    set({files:[next,...data.files.filter(f=>f.id!==next.id)],message:known?'该字体已添加，已切换使用。':''});
  } catch (err) {
    if(version!==change)return;
    const message=err instanceof DOMException && err.name==='QuotaExceededError' ? '本机存储空间不足，未添加字体。'
      : err instanceof Error && err.message.startsWith('请选择') ? err.message : '无法使用这个字体文件，请检查格式和文件是否完整。';
    set({busy:false,message});
  }
}

export async function removeFont(entry:FontEntry) {
  if(data.busy || !data.files.some(f=>f.id===entry.id))return;
  set({busy:true,message:''});
  try {
    await storeFont(entry);
    if(data.active===entry.id) apply('');
    set({busy:false,files:data.files.filter(f=>f.id!==entry.id)});
  } catch { set({busy:false,message:'未能移除字体，原字体仍保留。'}); }
}
