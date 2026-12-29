import { expect, type Page } from '@playwright/test';
import { composer, rootAction, send } from './helpers';
import { branch, buttons, nodes } from './intentModel';

// 测界面授权和恢复，不调用真实的外部服务。对应的真实回执校验见 test_practice_intent.py。
export async function studySuggestions(page: Page) {
  const first = 'a'.repeat(32);
  let proof = first;
  let permitted = true, checks = 0;
  const requests:string[] = [];
  const background:string[] = [];
  await page.route(/\/nodes\/[^/]+\/messages(?:\?regionId=[^/]+)?$/, async route => {
    const original = await route.fetch();
    const rows = await original.json();
    for (const row of rows) if (row.role === 'assistant') row.context = {...row.context,studySeqs:[42]};
    await route.fulfill({json:rows});
  });
  await page.route('**/nodes/*/intent/access', async route => {
    const data = route.request().postDataJSON();
    expect(data.proof).toMatch(/^[a-d]{32}$/);
    expect(data.detectChanges).toBe(true);
    expect(data.requestId).toBeUndefined();
    expect(JSON.stringify(data)).not.toContain('我的草稿');
    checks++;
    await route.fulfill({json:permitted && (data.proof === proof || {changed:proof})});
  });
  await page.route(/\/nodes\/[^/]+\/intent(?:\/idea)?$/, async route => {
    const data = route.request().postDataJSON();
    expect(data.localRevision).toBeTruthy();
    if (data.purpose) expect(data.origin?.messageId).toBeTruthy();
    requests.push(data.mode ?? data.purpose);
    if (proof !== first && data.automatic) {
      background.push(data.mode ?? data.purpose);
      if (data.mode === 'chat') expect([data.withFirst,data.withDirections]).toEqual([true,true]);
    }
    const name = proof === first ? '比较条件' : '验证变化';
    const hint = proof === first ? '换个例子呢？' : '为什么两次结果不同？';
    await route.fulfill({json:{completion:data.purpose ? name : data.mode === 'chat' ? hint : '怎么验证？',
      branches:data.withDirections ? proof[0] === 'd' ? [{title:'边界条件',question:'怎样确定范围？'}]
        : [{title:'控制变量', question:'怎样排除其他因素？'}] : [],
      capsule:null,studyProof:proof}});
  });
  await send(page,'怎么比较条件？');
  const input = composer(page);
  await expect(input).toHaveAttribute('placeholder','换个例子呢？');
  await branch(page).click();
  await expect(nodes(page)).toHaveCount(1);
  await nodes(page).first().click();
  await input.press('Tab');
  await expect(input).toHaveValue('怎样排除其他因素？');
  await input.fill('我的草稿还没写好');
  await page.getByLabel('分支标题').fill('改到一半的标题');
  await page.reload();
  await expect(nodes(page)).toHaveCount(1);
  await expect(input).toHaveValue('我的草稿还没写好');
  await expect(page.getByLabel('分支标题')).toHaveValue('改到一半的标题');
  expect(requests).toEqual(['chat','branch']);
  const previous = checks;
  permitted = false;
  await page.evaluate(() => window.dispatchEvent(new Event('mindnova:study')));
  await expect.poll(() => checks).toBeGreaterThan(previous);
  await expect(nodes(page)).toHaveCount(0);
  await expect(input).toHaveValue('我的草稿还没写好');
  await expect(page.getByLabel('分支标题')).toHaveValue('改到一半的标题');
  await buttons(page,'取消分支').click();
  await expect(input).not.toHaveAttribute('placeholder','换个例子呢？');
  permitted = true;
  await page.evaluate(() => window.dispatchEvent(new Event('mindnova:study')));
  await expect(input).toHaveAttribute('placeholder','换个例子呢？');
  await rootAction(page,'新思路');
  await expect(page.getByRole('textbox',{name:'思路名称'})).toHaveAttribute('placeholder','比较条件');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('textbox',{name:'思路名称'})).toHaveCount(0);
  proof = 'b'.repeat(32);
  const check = page.waitForResponse(r => r.url().endsWith('/intent/access'));
  await page.evaluate(() => window.dispatchEvent(new Event('mindnova:study')));
  await check;
  await expect(input).not.toHaveAttribute('placeholder','换个例子呢？');
  expect(requests).toEqual(['chat','branch','name']);
  // 不点击输入框。连续交卷时只刷新最后一个版本，同一次本机处理复用已开启的对话和方向。
  proof = 'c'.repeat(32);
  await page.evaluate(() => window.dispatchEvent(new Event('mindnova:study')));
  await expect(input).toHaveAttribute('placeholder','为什么两次结果不同？');
  await expect.poll(() => background).toEqual(['chat','name']);
  await page.evaluate(() => window.dispatchEvent(new Event('mindnova:study')));
  await rootAction(page,'新思路');
  await expect(page.getByRole('textbox',{name:'思路名称'})).toHaveAttribute('placeholder','验证变化');
  await page.keyboard.press('Escape');
  await branch(page).click();
  await expect(nodes(page)).toHaveCount(1);
  await expect(input).toHaveValue('我的草稿还没写好');
  await expect(page.getByLabel('分支标题')).toHaveValue('改到一半的标题');
  expect(requests).toEqual(['chat','branch','name','chat','name']);
  // 新建议确实换了方向时，原先的个人草稿仍可来回编辑，不把它覆盖到新方向上。
  proof = 'd'.repeat(32);
  await page.evaluate(() => window.dispatchEvent(new Event('mindnova:study')));
  await expect(nodes(page).first()).toContainText('边界条件');
  await expect(input).toHaveValue('我的草稿还没写好');
  await nodes(page).first().click();
  await expect(input).toHaveValue('');
  await buttons(page,'草稿 1').click();
  await expect(input).toHaveValue('我的草稿还没写好');
  await expect(page.getByLabel('分支标题')).toHaveValue('改到一半的标题');
}

export async function legacyPractice(page: Page) {
  let resume!: () => void;
  const wait = new Promise<void>(resolve => { resume=resolve; });
  const revision = (n:number) => n.toString().padStart(32,'0');
  const calls:string[] = [];
  let active = '';
  await page.route('**/nodes/*/intent/access', async route => {
    const req = route.request().postDataJSON();
    expect(req.detectChanges).toBe(true);
    await route.fulfill({json:!!active && (active === req.proof || {changed:active})});
  });
  await page.route('**/nodes/*/intent',async route => {
    const tag = active;
    calls.push(tag);
    const data = route.request().postDataJSON();
    expect(data.mode).toBe('chat');
    expect(data.localRevision).toBeTruthy();
    expect(data.withDirections).toBe(false);
    if (tag === revision(7)) await wait;
    await route.fulfill({json:{completion:!tag ? '之前的建议？' : tag === revision(7) ? '较早的结果？' : '这次怎样验证？',
      branches:[],capsule:null,studyProof:tag || undefined}});
  });
  const input = composer(page);
  await send(page,'怎么验证这个想法？');
  await expect(input).toHaveAttribute('placeholder','之前的建议？');
  active = revision(7);
  await page.evaluate(() => window.dispatchEvent(new Event('mindnova:study')));
  await expect.poll(() => calls.length).toBe(2);
  await input.fill('我正写到一半');
  active = revision(8);
  await page.evaluate(() => window.dispatchEvent(new Event('mindnova:study')));
  try {
    await expect.poll(() => calls.length).toBe(3);
  } finally { resume(); }
  await expect(input).toHaveValue('我正写到一半');
  await input.fill('');
  await expect(input).toHaveAttribute('placeholder','这次怎样验证？');
  await page.reload();
  await expect(input).toHaveAttribute('placeholder','这次怎样验证？');
  expect(calls).toEqual(['',revision(7),revision(8)]);
}
