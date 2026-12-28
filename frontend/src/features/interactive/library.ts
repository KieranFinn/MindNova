import { errorText } from '../../shared/api/core';
import { editFigure, figures } from '../../shared/api/figures';
import { validateSpec, type FigureRecord } from './state';
import { Changes, FigureSession } from './session';
import { pendingDrafts } from './pendingDrafts';
import { ANSWER_SLOT, FIRST_UNUSED, INLINE_SLOTS } from './slots';

export { FigureSession };
export type { Snapshot } from './session';

type Attachment = { messageId: string; slot: number; session: FigureSession; spec: FigureRecord['spec'] };
type Slots = Map<string, Attachment>;
type Index = { known: Set<string>; slots: Slots; error?: string };
type View = { entries: readonly Attachment[]; known: boolean; virtual: boolean; error?: string };
const empty: View = { entries: [], known: false, virtual: false };
type Messages = ReadonlyMap<string, string | null>;
const key = (messageId: string, slot: number) => messageId + ':' + slot;
export class FigureLibrary extends Changes {
  readonly nodeId: string;
  readonly cacheScope = Object.freeze({});
  private region: string;
  private index: Index = { known: new Set(), slots: new Map() };
  private views = new Map<string, View>();
  private pending = empty;
  private plain = { ...empty, known: true };
  private messages: Messages = new Map();
  private sessions = new Map<string, FigureSession>();
  private active?: AbortController;
  private players = new Map<FigureSession, Set<() => void>>();
  private connect(record: FigureRecord, messages: Messages) {
    const pending = pendingDrafts.take(record, this.region, messages);
    if (pending) return pending;
    return new FigureSession(record, editFigure);
  }
  watch(session: FigureSession, stop: () => void) {
    const group = this.players.get(session) ?? new Set();
    this.players.set(session, group);
    group.add(stop);
    return () => {
      group.delete(stop);
      if (!group.size) this.players.delete(session);
    };
  }
  pause(session: FigureSession, except?: () => void) {
    for (const stop of this.players.get(session) ?? []) if (stop !== except) stop();
  }
  constructor(nodeId: string, region: string) { super(); this.nodeId = nodeId; this.region = region; }
  get regionId() { return this.region; }
  get = () => this.index;
  lookup = (messageId: string, slot: number) => slot < INLINE_SLOTS ? this.index.slots.get(key(messageId, slot))?.session : undefined;
  attached(messageId: string) {
    return this.views.get(messageId)?.entries ?? empty.entries;
  }
  answer(messageId: string) {
    return this.views.get(messageId) ?? (this.index.known.has(messageId) ? this.plain : this.pending);
  }

  /** 同一回答只有图、槽位、可见状态改变时才替换快照。未选视角的标题也依赖图的规格。 */
  private update(next: Index) {
    const { known, slots, error } = next;
    const groups = new Map<string, Attachment[]>();
    for (const item of slots.values()) {
      const entries = groups.get(item.messageId);
      if (entries) entries.push(item);
      else groups.set(item.messageId, [item]);
    }
    const views = new Map<string, View>();
    const virtual = slots.size > 20;
    for (const [id, entries] of groups) {
      entries.sort((a, b) => a.slot - b.slot);
      const prior = this.views.get(id);
      const same = prior && prior.entries.length === entries.length && entries.every(({ slot, session, spec }, i) => {
        const last = prior.entries[i];
        return slot === last.slot && session === last.session && spec === last.spec;
      });
      const ready = known.has(id);
      views.set(id, same && prior.known === ready && prior.error === error && prior.virtual === virtual
        ? prior : { entries: same ? prior.entries : entries, known: ready, error, virtual });
    }
    if (this.index.error !== error) {
      this.pending = { ...empty, error };
      this.plain = { ...this.pending, known: true };
    }
    this.views = views;
    this.index = next;
    this.changed();
  }
  private include(row: FigureRecord, slots: Slots, messages: Messages, discard = false) {
    if (row.nodeId !== this.nodeId || !validateSpec(row.spec)) return false;
    let entry = this.sessions.get(row.id);
    if (entry) entry.receive(row, discard);
    else {
      entry = this.connect(row, messages);
      this.sessions.set(row.id, entry);
    }
    const spec = entry.get().record.spec;
    for (const { messageId, slot } of row.anchors) {
      if (Number.isSafeInteger(slot) && slot >= 0 && slot < FIRST_UNUSED) {
        slots.set(key(messageId, slot), { messageId, slot, session: entry, spec });
      }
    }
    return true;
  }
  addIllustration(row: FigureRecord, messageId: string, slot: number) {
    if (!row.spec.walk || !this.messages.has(messageId) || slot !== ANSWER_SLOT
        || !row.anchors.some(a => a.messageId === messageId && a.slot === slot && a.version === 1)) return false;
    const slots = new Map(this.index.slots);
    if (!this.include(row, slots, this.messages)) return false;
    // 旧读取可能不含刚插入的记录。调用处随后会刷新同批次其余视角。
    this.active?.abort();
    this.update({ ...this.index, slots });
    return true;
  }
  load = async (discard?: string, messages = this.messages) => {
    this.messages = messages;
    this.active?.abort();
    const request = new AbortController();
    this.active = request;
    let next: Index;
    try {
      const rows = await figures(this.nodeId, request.signal, this.region);
      if (request.signal.aborted) return;
      const slots: Slots = new Map();
      for (const row of rows) this.include(row, slots, messages, row.id === discard);
      next = { known: new Set(messages.keys()), slots };
    } catch (e) {
      if (request.signal.aborted) return;
      next = { ...this.index, error: errorText(e, '图示历史暂时读不到。') };
    }
    if (this.active === request) this.active = undefined;
    this.update(next);
  };
  flush = () => {
    for (const entry of this.sessions.values()) {
      this.pause(entry);
      if (!entry.get().error) entry.settle();
    }
  };
  warnBeforeClose = (event: BeforeUnloadEvent) => {
    if (!pendingDrafts.hasErrors() && !Array.from(this.sessions.values()).some(row => row.get().error)) return;
    event.preventDefault();
    event.returnValue = true;
  };
  close = () => {
    this.active?.abort();
    this.flush();
    for (const item of this.sessions.values()) pendingDrafts.remember(item, this.region);
  };
}
