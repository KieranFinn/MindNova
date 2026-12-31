import assert from 'node:assert/strict';
import test from 'node:test';
import {
  exportTemplate, installedRevision, localAddress, modelLabel, originOf, profileFor, readTemplate, required, settingsFrom, templateOf,
} from '../../src/shared/profileTemplate.ts';
import type { ModelProfile, ModelProfiles } from '../../src/shared/types/settings.ts';

const primary: ModelProfile = {
  id: 'default', name: '主要', provider: 'openai', model: 'alpha', baseUrl: 'https://example.com/v1',
  inputBudget: 4200, outputLimit: 1024, capabilities: ['chat', 'stream', 'structured'],
  ready: true, hasKey: true, verified: ['chat'],
};

test('复制模板只取纯数据，密钥、已验证能力和所属编号均留在原处', () => {
  const unsafe = { ...primary, apiKey: 'never-export', keyOrigins: ['private-account'] };
  const text = exportTemplate(unsafe);
  assert.doesNotMatch(text, /never-export|private-account|apiKey|keyOrigins|hasKey|verified|"id"/);
  const copy = readTemplate(text);
  assert.deepEqual(copy, templateOf(primary));
  copy.capabilities.splice(0);
  assert.equal(primary.capabilities.length, 3);
  const offline = readTemplate(exportTemplate({ ...unsafe, provider: 'fake' }));
  assert.equal(offline.baseUrl, '');
  assert.equal(offline.model, '');
});

test('旧对话模板导入、复制和导出都补上结构化能力，纯向量保持独立', () => {
  const old = { ...primary, capabilities: ['chat'] } satisfies ModelProfile;
  const raw = { ...JSON.parse(exportTemplate(primary)), capabilities: ['chat'] };
  assert.deepEqual(readTemplate(JSON.stringify(raw)).capabilities, ['chat', 'structured']);
  assert.deepEqual(templateOf(old).capabilities, ['chat', 'structured']);
  assert.deepEqual(JSON.parse(exportTemplate(old)).capabilities, ['chat', 'structured']);
  const vector = { ...raw, capabilities: ['embedding'], baseUrl: 'http://127.0.0.1:7864/v1' };
  assert.deepEqual(readTemplate(JSON.stringify(vector)).capabilities, ['embedding']);
});

test('导入模板拒绝未知字段、密钥、无效协议和外部向量服务', () => {
  const good = JSON.parse(exportTemplate(primary));
  for (const value of [
    null, [], '', {}, { version: 2 }, { apiKey: 'do-not-copy' }, { verified: ['chat'] }, { provider: 'unknown' },
    { capabilities: ['stream'] }, { capabilities: ['chat', 'chat'] }, { capabilities: ['embedding'] },
    { baseUrl: 'file:///elsewhere' }, { baseUrl: 'https://account:password@example.org' },
    { baseUrl: 'https://example.org/?token=v' }, { baseUrl: 'https://example.org/#fragment' },
    { model: '' }, { name: '' }, { outputLimit: 0 }, { inputBudget: 400.5 },
  ]) {
    const merged = typeof value === 'object' && value && Object.keys(value).length > 0 ? { ...good, ...value } : value;
    assert.throws(() => readTemplate(JSON.stringify(merged)));
  }
  assert.throws(() => readTemplate('{'));
  assert.throws(() => readTemplate('a'.repeat(8200)));
  assert.equal(readTemplate(JSON.stringify({
    ...good, capabilities: ['embedding'], baseUrl: 'http://127.0.0.1:1122/v1',
  })).capabilities[0], 'embedding');
});

test('任务跟随当前对话，向量只取显式指定的本机连接', () => {
  const state: ModelProfiles = {
    profiles: [primary, { ...primary, id: 'second' }], defaultId: 'default',
    tasks: { chat: 'second', diagram: 'default' }, version: 1, locked: false, problem: null,
  };
  assert.equal(profileFor(state, 'summary')?.id, 'second');
  assert.equal(profileFor(state, 'diagram')?.id, 'default');
  assert.equal(profileFor(state, 'embedding'), undefined);
  assert.equal(required('merge'), 'structured');
  assert.equal(required('intent'), 'structured');
  assert.equal(required('summary'), 'chat');
  assert.equal(required('embedding'), 'embedding');
  const current = settingsFrom(state);
  assert.equal(current.version, 1);
  assert.deepEqual(Object.keys(current.taskModels ?? {}), ['diagram']);
  assert.doesNotMatch(JSON.stringify(current), /verified|hasKey|capabilities/);
});

test('快捷型号只影响对话与跟随任务，独立任务和模板导出保留原型号', () => {
  const template = { ...primary, chatModel: 'override' };
  const state: ModelProfiles = {
    profiles: [template], defaultId: primary.id, tasks: { practice: primary.id },
    version: 10, locked: false, problem: null,
    chatQuick: { profileId: primary.id, defaultBudget: 3200, effort: 'high', inputBudget: 2048 },
  };
  const current = settingsFrom(state);
  assert.equal(current.model, template.chatModel);
  assert.equal(current.chatReady, true);
  assert.deepEqual(current.chatQuick, state.chatQuick);
  assert.equal(profileFor(state, 'summary')?.model, template.chatModel);
  assert.deepEqual(profileFor(state, 'chat')?.verified, []);
  assert.equal(current.taskModels?.practice?.model, primary.model);
  assert.deepEqual(profileFor(state, 'practice')?.verified, primary.verified);
  assert.doesNotMatch(exportTemplate(template), /override|chatModel|effort|chatQuick/);
});

test('密钥提示仅匹配相同协议、主机和端口，向量限定回环地址', () => {
  assert.equal(originOf('https://example.com/v1'), 'https://example.com');
  assert.notEqual(originOf('http://example.com'), 'https://example.com');
  assert.notEqual(originOf('https://example.com:8000'), 'https://example.com');
  assert.notEqual(originOf('https://example.com:443'), 'https://example.com');
  assert.equal(originOf('无效'), '');
  assert.equal(localAddress('http://[::1]:11434'), true);
  assert.equal(localAddress('http://localhost.invalid'), false);
  assert.equal(localAddress('https://localhost@example.com'), false);
  assert.equal(localAddress('http://127.1:8080'), false);
  assert.equal(localAddress('https://user:pass@localhost'), false);
});

test('按选中的权重核对本机模型，缺失、损坏或没有版本时不可用', () => {
  const local = {selected: 'Q4_K_M', revision: 'local-1', stage: 'idle',
    choices: [{variant:'Q4_K_M', installed:true, size:1, partial:0}]} as const;
  const state = {...local, choices: [...local.choices]};
  assert.equal(installedRevision(state), 'local-1');
  assert.equal(installedRevision({...state, selected: 'Q4_K_S'}), undefined);
  assert.equal(installedRevision({...state, invalid:true}), undefined);
  assert.equal(installedRevision({...state, revision:undefined}), undefined);
  assert.equal(installedRevision(undefined), undefined);
  assert.equal(modelLabel({model:'alpha'}), 'alpha');
  assert.equal(modelLabel({model:'alpha', profileName:'工作'}), '工作 · alpha');
});
