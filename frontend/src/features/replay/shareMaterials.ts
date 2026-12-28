import { ApiError, getMessages, getTimeline } from '../../shared/api';
import { studyRecord, type StudyRecord } from '../../shared/api/study';
import type { Message, TimelineStep } from '../../shared/types';
import type { Frame } from './frames';
import { relationLabels } from '../relations/kinds';
import type { JourneyChapter } from './sharePacket';
import { outputs, params, publicFigure, publicText } from './sharePrivacy';

/** 本地核对用。不要把这一层写进文件。 */
export interface Material {
  index: number;
  chapter: JourneyChapter;
  provides: string[];
  requires: string[];
  derived?: boolean;
  restricted?: boolean;
}

const activity = {
  unavailable: '资料已撤回', 'practice.answered': '练习', 'practice.revealed': '练习', 'practice.hint': '题目提示',
  'practice.disputed': '存疑题目', 'practice.created': '建立练习', 'practice.case': '案例讲解',
  'figure.experiment': '参数实验', 'figure.created': '交互图解', 'figure.revision': '图解修订',
  'figure.case': '图解案例', 'figure.checkpoint': '图解现场',
  'card.accepted': '知识卡', 'card.revised': '修订知识卡', 'card.restored': '恢复知识卡',
} as Record<string, string>;
const labels: Partial<Record<TimelineStep['kind'], string>> = {
  ask: '问答', sent: '提问', start: '起点', root: '新思路', capsule: '灵感胶囊', branch: '分支',
  merge: '融合', extend: '延伸', abstract: '归纳', confirm: '确认思路', knowledge: '知识卡',
  report: 'Big Bang', diagram: '静态图示', reparent: '调整层级', placement: '调整位置',
  relation_save: '建立联系', relation_remove: '撤下联系',
};
export function labelFor(step: TimelineStep) {
  const value = step.kind === 'study' ? activity[step.data.activity] : labels[step.kind];
  return typeof value === 'string' ? value : undefined;
}

const pick = (index: unknown, options: string[]) =>
  typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < options.length ? index : undefined;
const validVersion = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : undefined;
const assisted: Record<string,string> = {
  hint: '作者看过提示', retry: '作者在复练', revealed: '作者看过参考答案', none: '作者未使用题内提示',
};
function note(c: JourneyChapter, value: string) {
  c.notes = [...c.notes ?? [], value];
}
function study(c: JourneyChapter, row: StudyRecord, personal: boolean) {
  const e = row.evidence;
  const practice = row.kind.startsWith('practice.');
  c.version = validVersion(practice ? e.questionVersion : e.figureVersion ?? row.version);
  c.text = publicText(practice ? e.prompt ?? e.title : e.content ?? e.title);
  if (practice && row.kind === 'practice.created') note(c, '这一步仅保留题组信息。题面随所选作答独立收录。');
  if (row.kind === 'practice.disputed') note(c, '这道题存在疑点，不用来判断对错。');
  if (row.kind === 'practice.hint') c.result = publicText(e.clue);
  if (row.kind === 'practice.answered' || row.kind === 'practice.revealed') {
    const options = Array.isArray(e.options) ? e.options.slice(0, 12).map(v => publicText(v, 1500)) : [];
    const answer = pick(e.correct, options);
    if (answer !== undefined && options.every(Boolean) && options.length > 1 && new Set(options).size === options.length) {
      c.kind = 'exercise';
      c.options = options;
      c.correct = answer;
      c.result = publicText(e.answerWhy);
      const choice = pick(e.choice, options);
      if (personal && choice !== undefined) c.author = {
        choice, reason: choice === answer ? undefined : publicText(e.explanation),
        assistance: assisted[String(e.assistance)] ?? '作者的提示使用情况不详',
      };
    } else note(c, '历史选项缺失或清理后无法区分，仅提供题干。');
  }
  if (row.kind.startsWith('figure.')) {
    c.kind = row.kind === 'figure.experiment' ? 'experiment' : 'figure';
    c.params = params(e.params);
    c.baseline = params(e.baseline);
    c.readings = outputs(e.outputs);
    c.baselineReadings = outputs(e.baselineOutputs);
    const time = (e.state as {time?: unknown} | undefined)?.time;
    if (typeof time === 'number' && Number.isFinite(time)) c.time = time;
    if (c.kind === 'experiment' && !c.baseline) note(c, '没有保留起始参数，不能重现最初的对照。');
  }
  if (row.kind === 'practice.case' && personal) c.result = [e.caseClue, e.caseWhy, e.caseResult]
    .map(v => publicText(v)).filter(Boolean).join('\n');
  if (!personal && (practice || e.caseId)) {
    if (row.kind === 'practice.case' || e.caseId && !practice) note(c, '未附带作者个人的案例路径。');
    return;
  }
  if (row.figure || row.figure === null || row.kind.startsWith('figure.')) {
    c.figure = publicFigure(row);
    if (!c.figure) note(c, '图解版本缺失或不能安全装载，保留可读记录。');
  }
}

type Messages = Map<string, Message>;
function conversation(m: Material, step: Extract<TimelineStep, { kind: 'ask' | 'sent' }>, messages: Messages) {
  const c = m.chapter;
  c.kind = 'question';
  const question = messages.get(step.data.question);
  if (!question || question.nodeId !== step.nodeId || question.role !== 'user') {
    note(c, '提问已不可用。');
    return;
  }
  c.text = publicText(question.content);
  if (step.kind === 'sent') return;
  const answer = step.data.answer && messages.get(step.data.answer);
  if (!answer || answer.nodeId !== step.nodeId || answer.role !== 'assistant' || answer.seq <= question.seq ||
      step.data.status !== 'completed' || answer.status !== 'completed') {
    note(c, '原回答未完成或无法核对，没有用后来的内容补齐。');
    return;
  }
  const trace = answer.context;
  if (trace?.referenceIds?.length || trace?.studySeqs?.length || trace?.mergeIds?.length ||
    trace?.summarizedNodes?.length || trace?.inheritedMessages || trace?.knowledgeIds?.length || trace?.figureId) {
    note(c, '原回答另有引用，未附带引用原文，请核对可见正文。');
  }
  // 需明确选中依赖的学习资料。跨区引用不在本文件的授权范围。
  if (trace) {
    m.requires.push(...(trace.studySeqs ?? []).map(seq => 's' + seq));
    m.requires.push(...(trace.knowledgeIds ?? []).map(id => 'c' + id));
    if (trace.figureId) m.requires.push('f' + trace.figureId);
    if (trace.referenceIds?.length) m.requires.push('outside');
    if (trace.mergeIds?.length || trace.inheritedMessages) m.requires.push('n' + step.nodeId);
    m.restricted = true;
  }
  c.result = publicText(answer.content);
  m.provides.push('m' + answer.id);
}

function structure(m: Material, step: TimelineStep) {
  const c = m.chapter;
  switch (step.kind) {
    case 'branch': case 'extend':
      c.kind = 'branch';
      c.text = '接下来，你会沿哪个问题继续？';
      c.result = publicText(step.data.title);
      m.requires.push(step.data.fork ? 'm' + step.data.fork : 'n' + step.data.parent);
      if (step.kind === 'extend') m.requires.push('n' + step.data.reference);
      break;
    case 'start': case 'root': case 'confirm': case 'capsule':
      c.text = publicText(step.data.title);
      if (step.kind === 'capsule') note(c, '只保留这个标题，收纳前的对话不在分享范围。');
      break;
    case 'knowledge': case 'report':
      c.text = publicText(step.texts.join('\n\n'));
      if (!c.text) note(c, '原文未保留或依据已经撤回。');
      if (step.kind === 'knowledge' && c.text && step.texts.length === step.data.cards.length) {
        m.provides.push(...step.data.cards.map(id => 'c' + id));
      }
      if (step.kind === 'report' && c.text) note(c, '仅含当时概览。');
      break;
    case 'diagram':
      c.text = '此处曾保存静态图示。';
      note(c, '未附带原始图示资源。');
      break;
    case 'abstract': case 'merge':
      c.kind = 'branch';
      c.text = '这些思路有哪些共通之处？';
      c.result = publicText(step.data.title);
      m.requires = (step.kind === 'abstract' ? step.data.children : step.data.sources).map(id => 'n' + id);
      if (step.kind === 'abstract') c.result += '\n' + publicText(step.data.reason);
      m.derived = true;
      break;
    case 'relation_save': case 'relation_remove':
      c.text = relationLabels[step.data.relation.kind];
      m.requires = ['n' + step.data.relation.fromId, 'n' + step.data.relation.toId];
      m.derived = true;
      break;
    case 'reparent': case 'placement':
      m.requires.push('n' + step.nodeId);
      if (step.kind === 'reparent' && step.data.parent) m.requires.push('n' + step.data.parent);
      c.text = step.kind === 'reparent' ? '调整了思路之间的层级。' : '调整了思路所在的位置。';
      break;
  }
  if (['start','root','branch','extend','capsule','confirm','abstract','merge'].includes(step.kind)) {
    m.provides.push('n' + step.nodeId);
  }
}

export async function materials(regionId: string, frames: Frame[], positions: number[], personal: boolean, signal: AbortSignal) {
  const needed = new Set<string>();
  for (const i of positions) {
    const s = frames[i].step;
    if (s.kind === 'ask' || s.kind === 'sent') needed.add(s.data.question);
    if (s.kind === 'ask' && s.data.answer) needed.add(s.data.answer);
  }
  const cache = new Map<string,Promise<Messages>>();
  function originals(id: string) {
    if (!cache.has(id)) cache.set(id, getMessages(id, regionId, signal).then(rows => new Map(rows.filter(r => needed.has(r.id)).map(r => [r.id,r]))));
    return cache.get(id)!;
  }
  const verify = async () => {
    const timeline = await getTimeline(regionId);
    const steps = new Map(timeline.map(s => [s.seq, s]));
    if (positions.some(i => JSON.stringify(frames[i].step) !== JSON.stringify(steps.get(frames[i].step.seq)))) {
      throw Error('所选材料已经变化，请退出回放后重新选择。');
    }
    return new Map(timeline.filter(s => s.kind === 'capsule_return').map(s => [s.nodeId, s.seq]));
  };
  const returned = await verify();
  const rows: Material[] = [];
  async function read(i: number) {
    const step = frames[i].step;
    const c: JourneyChapter = { label: labelFor(step) ?? '历史片段', text: '', kind: 'reading' };
    const m: Material = { index: i, chapter: c, provides: [], requires: [] };
    if (step.inferred) note(c, '旧记录根据留存资料推算，顺序可能有出入。');
    try {
      const gone = step.nodeId && step.seq < (returned.get(step.nodeId) ?? 0);
      if (gone || step.kind === 'study' && step.data.activity === 'unavailable' || 'withdrawn' in step.data && step.data.withdrawn) {
        note(c, '此处材料已撤回。');
      } else if (step.kind === 'ask' || step.kind === 'sent') {
        const messages = await originals(step.nodeId);
        conversation(m, step, messages);
        if (!personal && step.kind === 'ask' && step.data.answer && messages.get(step.data.answer)?.context?.studySeqs?.length) {
          c.result = undefined;
          m.provides = [];
          m.requires = [];
          c.notes = ['原回答引用了个人学习记录，未收录。'];
        }
      } else if (step.kind === 'study') {
        const entry = await studyRecord(regionId, step.seq, signal);
        if (entry.seq !== step.seq || entry.kind !== step.data.activity) throw Error('活动版本已经变化，请重新选择。');
        study(c, entry, personal);
        m.provides.push('s' + step.seq);
        if (c.figure && typeof entry.evidence.figureId === 'string') m.provides.push('f' + entry.evidence.figureId);
        if (entry.messageId) m.requires.push('m' + entry.messageId);
      } else if (step.kind === 'report' && !personal) {
        note(c, '概览可能包含个人作答，仅在允许展示个人记录时收录。');
      } else structure(m, step);
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error;
      note(c, '原始材料已失效，无法复原。');
    }
    return m;
  }
  // 限制并发。只有明确勾选的时间点才读取材料，撤掉预览即停止后续读取。
  for (let i = 0; i < positions.length && !signal.aborted; i += 4) {
    rows.push(...await Promise.all(positions.slice(i,i + 4).map(read)));
  }
  if (!signal.aborted) await verify();
  return rows;
}

/** 删除任一章节后都重新建立仅指向先前公开章节的引用，消除间接的未授权内容。 */
export function publish(rows: Material[], omitFigure: Set<number>, omitResult: Set<number>) {
  const visible = new Map<string, number>();
  return rows.map((m,i) => {
    const c = { ...m.chapter };
    if (c.figure && omitFigure.has(m.index)) {
      c.figure = undefined;
      note(c, '此处仅保留文字与数据。');
    }
    if (omitResult.has(m.index)) {
      c.result = undefined;
      c.figure = undefined;
      note(c, '未附带原回答。');
    }
    const references = m.requires.map(key => visible.get(key)).filter((n):n is number => !!n);
    if (references.length) c.references = [...new Set(references)];
    if (references.length !== m.requires.length) {
      if (m.restricted) {
        c.result = undefined;
        note(c, '回答依赖未公开的学习材料或外部引用，只保留提问。');
        return c;
      }
      if (m.derived) {
        c.text = '';
        c.result = undefined;
        note(c, '前置材料未全部公开，省略基于这些材料的归纳与联系。');
        return c;
      }
      note(c, '相关的前置材料不在此片段中。');
    }
    if (!omitResult.has(m.index)) m.provides.forEach(key => {
      if (key.startsWith('f') && !c.figure) return;
      if (key.startsWith('n') && references.length !== m.requires.length) return;
      visible.set(key,i+1);
    });
    return c;
  });
}
