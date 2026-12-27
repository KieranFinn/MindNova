import { errorText } from '../../shared/api/core';
import { editFigure, figures } from '../../shared/api/figures';
import { validateSpec, type FigureRecord } from './state';
import { Changes, FigureSession } from './session';
import { pendingDrafts } from './pendingDrafts';
import { ANSWER_SLOT, FIRST_UNUSED, INLINE_SLOTS } from './slots';

export { FigureSession };
export type { Snapshot } from './session';

type Index = { known: Set<string>; slots: Map<string, FigureSession>; error?: string };
type Messages = ReadonlyMap<string, string | null>;
const key = (messageId: string, slot: number) => messageId + ':' + slot;
export class FigureLibrary extends Changes {
  readonly nodeId: string;
  readonly cacheScope = Object.freeze({});
  private region: string;
  private index: Index = { known: new Set(), slots: new Map() };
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
  lookup = (messageId: string, slot: number) => slot < INLINE_SLOTS ? this.index.slots.get(key(messageId, slot)) : undefined;
  attached(messageId: string) {
    const entries: { slot: number; session: FigureSession }[] = [];
    if (!this.index.slots.size) return entries;
    for (let slot = 0; slot < FIRST_UNUSED; slot++) {
      const session = this.index.slots.get(key(messageId, slot));
      if (session) entries.push({ slot, session });
    }
    return entries;
  }
  private include(row: FigureRecord, slots: Map<string, FigureSession>, messages: Messages, discard = false) {
    if (row.nodeId !== this.nodeId || !validateSpec(row.spec)) return false;
    let entry = this.sessions.get(row.id);
    if (entry) entry.receive(row, discard);
    else {
      entry = this.connect(row, messages);
      this.sessions.set(row.id, entry);
    }
    for (const a of row.anchors) slots.set(key(a.messageId, a.slot), entry);
    return true;
  }
  addIllustration(row: FigureRecord, messageId: string, slot: number) {
    if (!this.messages.has(messageId) || slot !== ANSWER_SLOT
        || !row.anchors.some(a => a.messageId === messageId && a.slot === slot && a.version === 1)) return false;
    const slots = new Map(this.index.slots);
    if (!this.include(row, slots, this.messages)) return false;
    this.index = { ...this.index, slots };
    // 早于生成回执发出的读取可能还不含新图，换成新的读取，避免覆盖刚插入的记录。
    if (this.active) void this.load();
    this.changed();
    return true;
  }
  load = async (discard?: string, messages = this.messages) => {
    this.messages = messages;
    this.active?.abort();
    const request = new AbortController();
    this.active = request;
    try {
      const rows = await figures(this.nodeId, request.signal, this.region);
      if (request.signal.aborted) return;
      const slots = new Map<string, FigureSession>();
      for (const row of rows) this.include(row, slots, messages, row.id === discard);
      this.index = { known: new Set(messages.keys()), slots };
    } catch (e) {
      if (request.signal.aborted) return;
      this.index = { ...this.index, error: errorText(e, '图示历史暂时读不到。') };
    }
    if (this.active === request) this.active = undefined;
    this.changed();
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
