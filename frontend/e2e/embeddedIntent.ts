import { expect, type Page } from '@playwright/test';
import { currentTitle, openRegions } from './helpers';
import type { LocalIntent } from '../src/shared/types';

/** 彩蛋默认不醒。核对灯与桌宠同步时直接从已唤醒的状态开始。 */
export const awake = (page: Page) => page.addInitScript(() => {
  localStorage.setItem('mindnova.companion.v1', JSON.stringify({ awake: true }));
});
export const pet = (page: Page) => page.locator('.companion-visual');
const options = (page: Page) => page.getByText('高级设置', { exact: true });
const revision = (n: number) => n.toString().padStart(32, '0');
const place = (page: Page) => page.getByRole('region', { name: '本机模型' });
const btn = (page: Page, name: string) => place(page).getByRole('button', { name, exact: true });

async function settings(page: Page) {
  await openRegions(page);
  await page.getByRole('button', { name: /^设置/ }).click();
  await page.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:'意图识别'}).click();
}

async function manage(page: Page) {
  await openRegions(page);
  await page.getByRole('button', { name: /^设置/ }).click();
  await page.getByRole('navigation', {name:'设置分类'}).getByRole('button',{name:'模型管理'}).click();
  await btn(page, '管理').click();
  await expect(place(page)).toBeVisible();
}

// 拦截本机控制，正常对话由临时引擎离线回答。测试不下载权重、不动全局配置。
async function open(page: Page, enabled: boolean, hold?: (mode: string) => Promise<void> | undefined) {
  let seq = 0;
  const commands: string[] = [];
  const intents: { mode: string; localRevision: string; window:number; withDirections?:boolean; limit:number|null }[] = [];
  const local: LocalIntent = {
    choices: [
      { variant: 'Q4_K_M', size: 1280835840, installed: enabled, partial: 0 },
      { variant: 'Q4_K_S', size: 1217757440, installed: false, partial: 0 },
    ],
    ...(enabled ? { revision: revision(++seq), selected: 'Q4_K_M', usage: {
      startupMs: 840, loadMs: 420, firstMs: 223, elapsedMs: 541, inputTokens: 602, outputTokens: 16, reusedTokens: 512,
      peakResident: 1950000000, peakFootprint: 2010000000, peakMetal: 1310000000,
    } } : {}),
    stage: enabled ? 'loaded' : 'idle',
  };
  await page.route(/\/api\/v1\/settings\/model\?includeVersion=true/, async route => {
    const original = await route.fetch();
    await route.fulfill({ json: { ...await original.json(), localIntent: local } });
  });
  await page.route('**/settings/local-intent', async route => {
    const request = route.request();
    if (request.method() === 'POST') {
      const { command, variant, revision: prior } = request.postDataJSON();
      expect(prior).toBe(local.revision);
      commands.push(command);
      const weight = local.choices.find(w => w.variant === variant);
      if (command === 'install' && weight) {
        local.selected ||= variant;
        local.target = variant;
        local.stage = 'downloading';
        local.revision = revision(++seq);
        weight.partial = 500000000;
      } else if (command === 'pause' || command === 'unload') {
        delete local.target;
        local.stage = 'idle';
      } else if (command === 'remove' && weight) {
        local.revision = revision(++seq);
        weight.installed = false;
        weight.partial = 0;
      } else if (command === 'configured') {
        local.revision = revision(++seq);
        delete local.selected;
      } else throw Error('未预期的命令 ' + command);
    }
    await route.fulfill({ json: local });
  });
  await page.route('**/nodes/*/intent', async route => {
    const body = route.request().postDataJSON();
    intents.push(body);
    expect(body.localRevision).toBe(local.revision);
    await hold?.(body.mode);
    await route.fulfill({ json: {
      completion: body.mode === 'chat' ? '如果改变观察角度呢？' : '怎么验证？',
      branches: body.mode === 'branches' || body.withDirections ? [{ title: '反射', question: '反射角如何测量？' }] : [],
      capsule: null,
    } });
  });
  // 在首屏就选中本例的空节点。并发用例的旧回答不能先触发一次真实的自动补全。
  const response = await page.request.post('/api/v1/regions', { data: { name: '本机控制' } });
  await expect(response).toBeOK();
  const { id } = await response.json();
  await page.addInitScript(region => {
    if (!localStorage.getItem('deep_mind_hybrid_last_region')) localStorage.setItem('deep_mind_hybrid_last_region', region);
  }, id);
  await page.goto('/');
  await expect(currentTitle(page)).toHaveText('本机控制');
  return { commands, local, intents };
}

export { revision, place, btn, settings, manage, open, options };
