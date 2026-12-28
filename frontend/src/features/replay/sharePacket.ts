import type { FigureSpec, Params } from '../interactive/contract';
import type { FigureState } from '../interactive/state';

/** 只允许离线播放器认识的公开字段，不序列化会话、TimelineStep、StudyFact 或播放器实例。 */
export interface JourneyFigure {
  version: number;
  spec: FigureSpec;
  state: FigureState;
}
export interface JourneyChapter {
  /** 仅由公开材料编排器分配。不得填写应用数据库内部标识。 */
  publication?: { code: string; revision: number; provenance: string; basis: string[] };
  fork?: string;
  kind: 'question' | 'branch' | 'exercise' | 'experiment' | 'figure' | 'reading' | 'personal';
  label: string;
  text: string;
  result?: string;
  version?: number;
  options?: string[];
  correct?: number;
  author?: { choice: number; reason?: string; assistance?: string };
  baseline?: Params;
  params?: Params;
  readings?: string[];
  baselineReadings?: string[];
  time?: number;
  figure?: JourneyFigure;
  notes?: string[];
  /** 仅指向此文件已公开的更早章节，编号从 1 起。 */
  references?: number[];
}
export interface JourneyEntry {
  prediction?: string;
  consulted?: boolean;
  guesses?: { choice: number; seen: boolean }[];
  revealed?: boolean;
  notes?: string[];
  simulation?: FigureState;
  observations?: { params: Params; time: number; seen: boolean; reading?: string }[];
}
export interface Journey {
  format: 'mindnova-journey';
  version: 1;
  resources: string[];
  actions: string[];
  chapters: JourneyChapter[];
  progress?: { index: number; entries: JourneyEntry[]; copyId?: string };
}
export function packet(chapters: JourneyChapter[], progress?: Journey['progress']): Journey {
  const figures = chapters.some(c => c.figure);
  const exercises = chapters.some(c => c.correct !== undefined);
  return {
    format: 'mindnova-journey', version: 1,
    resources: ['text/1', ...(figures ? ['mindnova-player/1'] : [])],
    actions: ['view','predict','annotate','branch','save', ...(exercises ? ['attempt'] : []), ...(figures ? ['simulate'] : [])],
    chapters, progress,
  };
}

export function values(params?: Params): string {
  return Object.entries(params ?? {}).map(([k,v]) => k + ' = ' + v).join('　');
}
export function choiceText(c: JourneyChapter, choice: number) {
  return String.fromCharCode(65 + choice) + ' · ' + (c.options?.[choice] ?? '选项缺失');
}
/** 预览、无脚本后备和离线揭晓使用同一份人类可读材料。 */
export function outcome(c: JourneyChapter) {
  const author = c.author;
  return [
    c.correct != null ? '参考答案　' + choiceText(c, c.correct) : '',
    c.result,
    author ? '作者当时选择　' + choiceText(c, author.choice) : '',
    author?.assistance, author?.reason,
    c.params && '记录参数　' + values(c.params),
    c.time !== undefined && '记录时刻　' + c.time + ' 秒',
    c.readings?.length && '当时读数　' + c.readings.join('　'),
  ].filter(Boolean).join('\n\n');
}

const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export function staticJourney(data: Journey) {
  return '<p>当前环境未启用交互。可展开章节查看保留的文字与读数。</p>' + data.chapters.map((c, i) => {
    const text = [
      c.publication?.provenance, c.text, c.fork, ...(c.options?.map((_, n) => choiceText(c,n)) ?? []),
      c.baseline && '初值　' + values(c.baseline), c.baselineReadings?.join('　'),
      c.figure?.spec.goal, c.notes?.join('\n'),
    ].filter(Boolean).join('\n\n');
    const answer = [outcome(c), c.publication?.basis.join(' · ')].filter(Boolean).join('\n\n');
    return '<details id="chapter-' + (i+1) + '"><summary>' + (i + 1) + ' · ' + escapeText(c.label) + '</summary><p>'
      + escapeText(text) + '</p>' + (answer ? '<details><summary>查看记录</summary><p>' + escapeText(answer) + '</p></details>' : '')
      + '</details>';
  }).join('');
}

/** 仅对已交付的副本操作。前缀之外的章节、答题与个人笔记不会被序列化到新分支。 */
export function forkJourney(chapters: JourneyChapter[], entries: JourneyEntry[], through: number, topic: string, copyId: string) {
  if (!Number.isInteger(through) || through < 0 || through >= chapters.length || !topic.trim() || !copyId) throw Error('分支起点无效');
  const prefix = chapters.slice(0,through + 1).map((c,i) => ({
    ...c, references:c.references?.filter(n => Number.isInteger(n) && n > 0 && n <= i),
  }));
  prefix.push({kind:'personal',label:'我的分支',text:topic,references:[through+1]});
  return packet(prefix,{index:through + 1,entries:[...entries.slice(0,through + 1),{}],copyId});
}
