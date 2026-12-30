import { expect, test } from '@playwright/test';
import { answers, composer, send } from './helpers';
import { awake, open, pet } from './embeddedIntent';

test('回答首字前可亮灯，不能提前移动，完成后同一条回答不重复闪烁', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let active = '';
  let event = '';
  await page.addInitScript(()=>localStorage.setItem('mindnova.intent.lights.v1',JSON.stringify({answering:{enabled:true}})));
  await awake(page);
  await open(page, true);
  const companion = pet(page);
  const reviewed = page.waitForResponse(/\/drift\?message=/);
  await send(page, '海水为什么是咸的？');
  const first = new URL((await reviewed).url()).searchParams.get('message');
  await page.route('**/messages?stream=v2', async route => {
    active = route.request().postDataJSON().request_id;
    const saved = await route.fetch();
    const done = (await saved.text()).split('\n').find(row => row.startsWith('data:') && row.includes('message_id'));
    event = JSON.parse(done!.slice(5)).message_id;
    await gate;
    await route.fulfill({ response:saved });
  });
  await page.route('**/drift/live/*', async route => {
    const ready = event && route.request().url().endsWith('/' + active);
    await route.fulfill({json:ready ? {event,stage:2} : {waiting:true}});
  });
  await page.route(/\/drift\?message=/, route => route.fulfill({
    json:{event,stage:2,first,direction:'海洋',proof:'1'.repeat(32)},
  }));
  await composer(page).fill('河口盐度如何变化？');
  await page.getByRole('button', {name:'发送', exact:true}).click();
  try {
    await expect(page.locator('.drift-light')).toHaveAttribute('data-stage','2');
    await expect(companion).toHaveAttribute('data-stage','second');
    await expect(companion).toHaveAttribute('data-lights',/\banswering\b/);
    await expect(companion).toHaveAttribute('data-lights',/\bsecond\b/);
    await expect(page.getByRole('button', {name:'停止',exact:true})).toBeVisible();
    await expect(answers(page)).toHaveCount(1);
    await expect(page.locator('.drift-offer')).toHaveCount(0);
    await expect(page.locator('.drift-light')).toHaveCount(0, {timeout:5000});
    await expect(page.locator('.composer-action')).toHaveAttribute('data-signal','answering');
    await expect(companion).toHaveAttribute('data-stage','answering');
    await expect(companion).toHaveAttribute('data-lights','answering');
  } finally {
    release();
  }
  await expect(answers(page)).toHaveCount(2);
  await expect(page.locator('.drift-offer')).toContainText('第 1、2 轮');
  await expect(page.locator('.drift-light')).toHaveCount(0);
  await expect(companion).toHaveAttribute('data-stage','ready');
  await expect(companion).toHaveAttribute('data-lights','ready');
});
