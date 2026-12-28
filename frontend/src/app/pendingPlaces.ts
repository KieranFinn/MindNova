/**
 * 摆放请求按区域依次提交，但图上可以连续操作。每个节点只保留最后落库的值和最后一次手势。
 * 早先失败不打断后面的手势，最后一次也失败时才回到真正存下的地方。
 */
export class PendingPlaces<T> {
  private entries = new Map<string, { saved: T; latest: symbol }>();

  private tail?: Promise<void>;

  keys() { return this.entries.keys(); }

  saved(id: string) { return this.entries.get(id)?.saved; }

  /** 显示不等写入。要等上一笔回执后，才能确定下一笔应核对的原坐标。 */
  enqueue<R>(work: () => Promise<R>): Promise<R> {
    const result = this.tail ? this.tail.then(work) : work();
    const release = () => { if (this.tail === settled) this.tail = undefined; };
    const settled = result.then(release, release);
    this.tail = settled;
    return result;
  }

  stage(next: Map<string, T>, before: (id: string) => T, put: (values: Map<string, T>) => void) {
    const gesture = Symbol();
    for (const id of next.keys()) {
      const entry = this.entries.get(id) ?? { saved: before(id), latest: gesture };
      entry.latest = gesture;
      this.entries.set(id, entry);
    }
    put(next);
    return (ok: boolean, corrected?: Map<string, T>) => {
      const sync = new Map<string, T>();
      for (const [id, value] of next) {
        const entry = this.entries.get(id);
        if (!entry) continue;
        if (ok) entry.saved = corrected?.has(id) ? corrected.get(id)! : value;
        if (entry.latest !== gesture) continue;
        if (!ok || corrected?.has(id)) sync.set(id, entry.saved);
        this.entries.delete(id);
      }
      if (sync.size) put(sync);
    };
  }
}
