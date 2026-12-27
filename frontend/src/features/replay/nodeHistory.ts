import type { Topic } from '../graph/layout';

type Nodes = Record<string, Topic>;
type Change = readonly [id: string, topic: Topic | null];

/** 每隔一段保存一次完整清单。翻到某一步时，只需从最近的清单补做这一小段的改动。 */
const EVERY = 64;

export class NodeHistory {
  readonly current: Nodes = Object.create(null);
  private base: Nodes = {};
  private changes: Change[] = [];
  private cached?: { changes: Change[]; end: number; nodes: Nodes };

  set(topic: Topic) {
    this.current[topic.id] = topic;
    this.changes.push([topic.id, topic]);
  }

  remove(id: string) {
    delete this.current[id];
    this.changes.push([id, null]);
  }

  /** 只缓存正在看的那一帧。即使从头播放到最后，内存也不会再装下一份份完整清单。 */
  capture(): () => Nodes {
    if (this.changes.length >= EVERY) {
      this.base = { ...this.current };
      this.changes = [];
    }
    const { base, changes } = this;
    const end = changes.length;
    return () => {
      if (!end) return base;
      if (this.cached?.changes === changes && this.cached.end === end) return this.cached.nodes;
      const nodes = { ...base };
      for (let i = 0; i < end; i += 1) {
        const [id, topic] = changes[i];
        if (topic) nodes[id] = topic;
        else delete nodes[id];
      }
      this.cached = { changes, end, nodes };
      return nodes;
    };
  }
}
