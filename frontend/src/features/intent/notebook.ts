import { preferences } from '../../shared/preferences.ts';
import type { ConversationNode, Message } from '../../shared/types';
import type { StudySource } from '../../shared/api/intent';
import { viewKey, type Direction, type Forecast } from './model.ts';

// 模型内容和用户文字分开。这里只存当前可恢复的编辑现场，不存点击、采纳或忽略记录。
export type Draft = { text: string; title?: string; mark?:string };
export type Row = Direction & { id: string };
export interface Page {
  study?: StudySource;
  id: string;
  answer: string;
  revision: string;
  selection?: string;
  occurrence?: number;
  proof: string;
  model: string;
  first?: string | null;
  empty?: true;
  rows?: Row[];
  picked?: string;
  edits: Record<string, Draft>;
}
export interface Next {
  study?: StudySource;
  model: string;
  proof: string;
  text: string | null;
  dismissed?: true;
  capsule?: Forecast['capsule'];
  fromChatModel?: true;
}
export interface Book {
  scope: string;
  active?: string;
  pages: Page[];
  next?: Next;
  name?: Next;
  opening?: Next;
}
const prefix = 'mindnova.intent.workspace.';
const key = (nodeId: string) => prefix + nodeId;

// 每个窗口只借一个划词位置。已编辑的引文属于未发草稿，单独保存，不带预测或学习反馈。
type QuotedDraft = Pick<Page,'id'|'answer'|'revision'|'proof'|'occurrence'|'picked'|'edits'> & { excerpt:string };
type Stored = Book & { quotes?:QuotedDraft[] };
let temporary: { nodeId:string; scope:string; page:Page; active:boolean } | undefined;
const selected = new WeakMap<Book, Page>();

export function ownsSelection(node:ConversationNode, id?:string) {
  return !!temporary && temporary.scope === viewKey(node,-1) && temporary.page.id === id;
}
// 只保留本次打开期间发生的删除屏障，防止跨区域的迟到响应重新建回已删除的现场。
const removed = new Set<string>();
export function wasRemoved(nodeId:string) { return removed.has(nodeId); }
export function clearBook(nodeId: string) {
  removed.add(nodeId);
  if (temporary?.nodeId === nodeId) temporary = undefined;
  preferences.removeItem(key(nodeId));
}

export function proof(answer: Message) {
  const audit = answer.context?.audit;
  return JSON.stringify([answer.id, answer.revision, answer.requestId, answer.seq,
    answer.context?.studySeqs, answer.context?.referenceIds, audit?.items.map(i =>
      [i.kind, i.nodeId, i.messageId, i.revision, i.questionId, i.ranges])]);
}

function validRow(row: Direction) {
  return typeof row?.title === 'string' && row.title.length <= 100 &&
    typeof row.question === 'string' && row.question.length <= 240;
}
function validNext(next?: Next) {
  return !next || (typeof next.proof === 'string' && (!next.capsule || validRow(next.capsule))
    && (next.text === null || typeof next.text === 'string' && next.text.length <= 240));
}
function validPage(page: Page) {
  return typeof page?.id === 'string' && typeof page.answer === 'string' && typeof page.revision === 'string'
    && (page.selection === undefined || typeof page.selection === 'string' && !!page.selection.trim())
    && (page.occurrence === undefined || Number.isSafeInteger(page.occurrence) && page.occurrence >= 0)
    && (page.first == null || typeof page.first === 'string')
    && (page.rows === undefined || (Array.isArray(page.rows) &&
      page.rows.every(r => typeof r?.id === 'string' && validRow(r))))
    && page.edits && typeof page.edits === 'object' && Object.values(page.edits).every(d =>
      typeof d?.text === 'string' && (d.title === undefined || typeof d.title === 'string'));
}
function stored(book:Book):Stored {
  const pages:Page[] = [], quotes:QuotedDraft[] = [];
  for (const page of book.pages) {
    if (!page.selection) { pages.push(page); continue; }
    const {id, answer, revision, proof, occurrence, picked, edits, selection:excerpt} = page;
    if (Object.values(edits).some(draft => draft.text || draft.title)) {
      quotes.push({id,answer,revision,proof,occurrence,picked,edits,excerpt});
    }
  }
  const active = pages.some(p=>p.id===book.active) || quotes.some(p=>p.id===book.active) ? book.active : undefined;
  return {...book, pages, active, quotes:quotes.length ? quotes : undefined};
}

// 一次性清走旧版落盘的划词建议。保留回答、草稿和原先使用的收件方边界。
export function forgetOldSelections() {
  try {
    for (const k of Object.keys(window.localStorage)) {
      if (!k.startsWith(prefix)) continue;
      const raw = preferences.getItem(k);
      if (!raw?.includes('"selection":')) continue;
      try {
        const book:Stored = JSON.parse(raw);
        if (!book.quotes && book.pages.every(validPage) && book.pages.some(p=>p.selection)) {
          preferences.setItem(k,JSON.stringify(stored(book)));
        }
      } catch { /* 损坏记录由 readBook 隔离，不覆盖用户内容。 */ }
    }
  } catch { /* 本机存储不可用时继续支持当前窗口。 */ }
}

export function readBook(node: ConversationNode): Book {
  const scope = viewKey(node, -1);
  let book:Book = {scope,pages:[]};
  try {
    const raw = preferences.getItem(key(node.id));
    const record:Stored | null = raw ? JSON.parse(raw) : null;
    if (record?.scope === scope && Array.isArray(record.pages) && record.pages.every(validPage)
        && validNext(record.next) && validNext(record.opening) && validNext(record.name)) {
      const { quotes, ...base } = record.pages.some(p=>p.selection) ? stored(record) : record;
      book = base;
      for (const {excerpt,...draft} of quotes ?? []) {
        const page = {...draft,selection:excerpt,model:''};
        if (validPage(page)) book.pages.push(page);
      }
    }
  } catch { /* 单个节点的缓存异常不影响问答或其他节点。 */ }
  if (temporary?.scope === scope) {
    const {page,active} = temporary;
    const index = book.pages.findIndex(p=>p.id===page.id);
    book.pages[index < 0 ? book.pages.length : index] = {...page,edits:{...page.edits}};
    if (active) book.active = page.id;
  }
  return book;
}

export function saveBook(node: ConversationNode, edit: (book: Book) => void) {
  const book = readBook(node);
  const previous = temporary?.scope === book.scope ? book.pages.find(p=>p.id===temporary?.page.id) : undefined;
  edit(book);
  const chosen = selected.get(book) ?? previous;
  if (chosen && book.pages.includes(chosen)) {
    temporary = {nodeId:node.id,scope:book.scope,page:chosen,active:book.active===chosen.id};
  } else if (previous) temporary = undefined;
  const record = stored(book);
  const location = key(node.id);
  const old = preferences.getItem(location);
  if (!record.pages.length && !record.quotes && !record.next && !record.name && !record.opening) {
    if (old !== null) preferences.removeItem(location);
    return;
  }
  const data = JSON.stringify(record);
  if (data !== old) preferences.setItem(location,data);
}

export function findPage(book: Book, answer: Message, selection?: string, occurrence=0) {
  return book.pages.find(row => row.answer === answer.id && row.revision === (answer.revision ?? '') &&
    row.selection === selection && (row.occurrence ?? 0) === occurrence && row.proof === proof(answer));
}
export function ensurePage(book: Book, answer: Message, model: string, selection?: string, occurrence=0) {
  let page = findPage(book,answer,selection,occurrence);
  if (!page) {
    page = { id:crypto.randomUUID(), answer:answer.id, revision:answer.revision ?? '', proof:proof(answer),
      selection, occurrence:occurrence || undefined, model, edits:{} };
    book.pages.push(page);
  } else if (page.model !== model) {
    // 接收方变化后不复用建议。保留用户改写的文字，不能把它当作新一轮模型输入。
    page.model = model;
    clearPrediction(page);
  }
  if (selection) selected.set(book,page);
  return page;
}

export function clearPrediction(page:Page) {
  delete page.rows;
  delete page.first;
  delete page.empty;
  delete page.study;
  if (!page.edits[page.picked ?? '']) delete page.picked;
}

// 仅随草稿保存一个局部匹配标记，不把被替换的预测文字写回磁盘。
// 两个方向只有标题和首问都一致才复用，不能按流式槽位或新列表的下标认领草稿。
export function directionMark(row:Direction) {
  let code = 14695981039346656037n;
  for (const char of JSON.stringify([row.title.trim(),row.question.trim()])) {
    code = BigInt.asUintN(64, (code ^ BigInt(char.codePointAt(0)!)) * 1099511628211n);
  }
  return code.toString(36);
}

export function reconnectEdits(page:Page) {
  const rows = page.rows ?? [];
  const current = new Set(rows.map(row=>row.id));
  const pending = Object.entries(page.edits).filter(([id,d]) => id && !current.has(id) && (d.text || d.title));
  if (!pending.length) return;
  for (const row of rows) {
    if (page.edits[row.id]) continue;
    const mark = directionMark(row);
    // 旧版只有用户自己的文字。首问全文唯一匹配时才能接回，其他草稿仍供用户选择。
    const matches = pending.filter(([,d]) => d.mark ? d.mark === mark : d.text.trim() === row.question.trim());
    if (matches.length !== 1) continue;
    const [old,draft] = matches[0];
    if (!page.edits[old]) continue;
    page.edits[row.id] = {...draft,mark};
    delete page.edits[old];
    if (page.picked === old) page.picked = row.id;
  }
}

export function directions(rows: Direction[], exclude: (string | null | undefined)[], limit: number | null,
  identity = crypto.randomUUID() as string, live: Array<Direction & { index: number }> = []): Row[] {
  const key = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  const used = new Set(exclude.map(x => key(x ?? '')));
  const names = new Set<string>();
  return rows.filter(row => {
    if (!validRow(row)) return false;
    const question = key(row.question);
    const name = key(row.title);
    if (!question || used.has(question) || !name || names.has(name)) return false;
    names.add(name);
    used.add(question);
    return true;
  }).slice(0,limit ?? undefined).map(row => {
    const streamed = live.find(r => r.title === row.title && (!r.question || row.question.startsWith(r.question) || r.question.startsWith(row.question)));
    return { title:row.title, question:row.question, id:streamed ? identity + '/' + streamed.index : crypto.randomUUID() };
  });
}
