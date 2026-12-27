import { sameSpec, type FigureSession, type Snapshot } from './session.ts';
import type { FigureRecord } from './state.ts';

type Pending = { item: FigureSession; region: string; release: () => void };

const unresolved = (s: Snapshot) => s.dirty || s.writing || s.restoring || s.retryAction || s.conflict;

/** 仅本窗口内存保留未写妥的操作和原幂等号。无画布、定时重试、网络或本地存储。 */
export class PendingDrafts {
  private pending = new Map<string, Pending>();

  remember(item: FigureSession, region: string) {
    const value = item.get();
    const id = value.record.id;
    if (!id || !unresolved(value)) return;
    this.pending.get(id)?.release();
    const stop = item.subscribe(() => { if (!unresolved(item.get())) release(); });
    const release = () => {
      stop();
      if (this.pending.get(id)?.item === item) this.pending.delete(id);
    };
    this.pending.set(id, { item, region, release });
  }

  /** 必须已重新获准读取该节点、图及原始回答。单凭编号不能取走旧的本地操作。 */
  take(row: FigureRecord, region: string, messages: ReadonlyMap<string, string | null>) {
    const saved = this.pending.get(row.id);
    if (!saved || region !== saved.region) return;
    const old = saved.item.get().record;
    const initial = old.anchors.find(a => a.version === 1);
    if (old.nodeId !== row.nodeId || !initial || !messages.has(initial.messageId) || !sameSpec(old.spec, row.spec)
      || !row.anchors.some(a => a.messageId === initial.messageId && a.slot === initial.slot && a.version === 1)) return;
    saved.release();
    saved.item.receive(row);
    return saved.item;
  }

  remove(nodes: Iterable<string>, region?: string) {
    const forgotten = new Set(nodes);
    for (const entry of this.pending.values()) {
      if (entry.region === region || forgotten.has(entry.item.get().record.nodeId)) entry.release();
    }
  }

  hasErrors() {
    return Array.from(this.pending.values()).some(e => !!e.item.get().error);
  }
}

export const pendingDrafts = new PendingDrafts();
