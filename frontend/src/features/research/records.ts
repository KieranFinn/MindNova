import type { Entry, Link, Reading, ResearchFile } from '../../shared/api/research';

const labels = new Map(Object.entries({
  question: '问题', proposal: '提议', decision: '决定', idea: '想法', direction: '方向', hypothesis: '假设',
  observation: '观察', correction: '更正', evidence: '证据', counterexample: '反例', implementation: '实施',
  verification: '验证', rejection: '否决', open: '待议', unverified: '待核实', corrected: '后有更正', adopted: '后有采纳',
  rejected: '后有否决', replaced: '后有替代', reopened: '后有重开',
  user: '用户', assistant: '助手', author: '作者', reviewer: '审阅者',
  extends: '延伸', relates: '关联', responds: '回应', refines: '细化', questions: '质疑', corrects: '更正',
  adopts: '采纳', applies: '应用', replaces: '替代', rejects: '否决', supports: '支持', contradicts: '反驳',
  verifies: '验证', reopens: '重开', depends: '依据',
}));

export const label = (key: string) => labels.get(key) || key;
const dates = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23',
});
export function stamp(time?: string | null): string {
  const value = time && Date.parse(time);
  return typeof value === 'number' && Number.isFinite(value) ? dates.format(value) : '时间未提供';
}

export interface RecordEntry extends Entry {
  batch: string;
  batchTitle: string;
  next: Link[];
}
export interface Windowed {
  rows: RecordEntry[];
  index: Map<string, RecordEntry>;
  topics: Map<string, string>;
  turns: Map<number, string | null>;
  links: number;
}

/** 先确定当时可见的记录，再推导关系、状态和主题。历史时点禁止从今天的关联补全。 */
export function project(collection: ResearchFile, through?: number): Windowed {
  const rows: RecordEntry[] = [];
  const index = new Map<string, RecordEntry>();
  const topics = new Map<string, string>();
  const turns = new Map<number, string | null>();
  let links = 0;
  for (const batch of collection.batches) {
    for (const entry of batch.changes) {
      if (through && entry.source.turn > through) continue;
      turns.set(entry.source.turn, entry.source.turnStartedAt);
      topics.set(entry.topic, collection.topics[entry.topic] ?? entry.topic);
      const row: RecordEntry = {
        ...entry, batch: batch.batchId, batchTitle: batch.title, next: [],
        links: entry.links.filter(link => index.has(link.to)),
      };
      for (const link of row.links) {
        const previous = index.get(link.to);
        if (!previous) continue;
        previous.next.push({ to: row.id, rel: link.rel });
        links++;
      }
      rows.push(row);
      index.set(row.id, row);
    }
  }
  return { rows, index, topics, turns, links };
}

export function checked(value: Reading, at: string) {
  const source = value?.document;
  const batches = source?.batches;
  if (source?.format !== 'mindnova-mtl' || source.version !== '0.1' || source.visibility !== 'private'
    || !Array.isArray(batches) || (at && batches[batches.length - 1]?.batchId !== at)) {
    throw new Error('无法核对这个版本的材料，已停止显示。');
  }
  return value;
}

export function signalOf(row: RecordEntry) {
  const changes = new Set(row.next.map(link => link.rel));
  return [changes.has('corrects') && '后有更正', changes.has('adopts') && '后有采纳',
    changes.has('rejects') && '后有否决', changes.has('replaces') && '后有替代',
    changes.has('reopens') && '后有重开'].filter(Boolean).join(' · ');
}
