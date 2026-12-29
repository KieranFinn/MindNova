/** 字体文件只进当前应用的本机存储。枚举名称时不解码整套字体。 */
export interface FontEntry { id: string; title: string }
const validID = (id:string) => /^file-[a-f0-9]{64}$/.test(id);
const max = 48 * 1024 * 1024;
const formats = new Set([0x00010000,0x74727565,0x4f54544f,0x774f4646,0x774f4632]);

function database() {
  return new Promise<IDBDatabase>((resolve,reject)=>{
    const opening=indexedDB.open('mindnova.typefaces',1);
    opening.onupgradeneeded=()=>{
      opening.result.createObjectStore('names',{keyPath:'id'});
      opening.result.createObjectStore('files');
    };
    opening.onerror=()=>reject(opening.error);
    opening.onsuccess=()=>resolve(opening.result);
  });
}

async function read<T>(store:string, request:(s:IDBObjectStore)=>IDBRequest<T>):Promise<T> {
  const db=await database();
  try {
    return await new Promise<T>((resolve,reject)=>{
      const r=request(db.transaction(store).objectStore(store));
      r.onsuccess=()=>resolve(r.result);
      r.onerror=()=>reject(r.error);
    });
  } finally { db.close(); }
}

export const listFonts=async():Promise<FontEntry[]>=>{
  const entries:FontEntry[]=await read('names',s=>s.getAll());
  return entries.filter(e=>validID(e?.id) && typeof e.title==='string');
};

export async function storeFont(entry:FontEntry, data?:ArrayBuffer) {
  const db=await database();
  try {
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction(['names','files'],'readwrite');
      tx.oncomplete=()=>resolve();
      tx.onabort=()=>reject(tx.error);
      const names=tx.objectStore('names'), files=tx.objectStore('files');
      if (data) { names.put(entry); files.put(data,entry.id); }
      else { names.delete(entry.id); files.delete(entry.id); }
    });
  } finally { db.close(); }
}

export async function decodeFont(id:string, input?:ArrayBuffer) {
  if (!validID(id)) throw new Error('字体索引无效');
  const bytes=input ?? await read<ArrayBuffer>('files',s=>s.get(id));
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength>max || bytes.byteLength<20) throw new Error('未找到完整字体');
  const view=new DataView(bytes);
  const type=view.getUint32(0);
  if (!formats.has(type) || (type===0x774f4646 || type===0x774f4632) && view.getUint32(16)>max*2)
    throw new Error('字体格式无效或解压后过大');
  return new FontFace('MN-'+id,bytes).load();
}

export async function inspectFont(file:File) {
  if (!/\.(ttf|otf|woff2?)$/i.test(file.name) || !file.size || file.size>max)
    throw new Error('请选择 48 MiB 以内的 TTF、OTF、WOFF 或 WOFF2 字体。');
  const data=await file.arrayBuffer();
  const digest=await crypto.subtle.digest('SHA-256',data);
  const id='file-'+Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
  const title=file.name.replace(/\.[^.]+$/u,'').replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/gu,'').trim().slice(0,80) || '本机字体';
  const face=await decodeFont(id,data);
  return {entry:{id,title},data,face};
}
