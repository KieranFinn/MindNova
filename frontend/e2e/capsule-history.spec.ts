import { expect, type Page } from '@playwright/test';
import { answers, composer, createRegion, currentTitle, send } from './helpers';
import { test } from './report-session';

// 隔离内存库运行真实应用接口。大量新增的胶囊不会改变其他用例的最近列表。
test.describe.configure({ mode: 'default' });
const rail = (page: Page) => page.getByRole('region', { name: '灵感胶囊' });
const fresh = (page: Page) => rail(page).getByRole('textbox', { name: '新的灵感' });
const toggle = (page: Page) => rail(page).locator('.capsule-toggle');
const recent = (page: Page) => rail(page).locator('.capsule-row:not(.leaving)');
const earlier = (page: Page) => page.getByRole('dialog', { name: '更早的灵感' });
const historyButton = (page: Page) => rail(page).getByRole('button', { name: /^更早的灵感/ });

async function makeRoom(page: Page, count: number) {
  await page.evaluate(async n => {
    for (let i = 1; i <= n; i++) {
      const response = await fetch('/api/v1/capsules', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: `后来的想法 ${i}` }),
      });
      if (!response.ok) throw Error('测试胶囊没有建成');
    }
  }, count);
}

async function inspect(page: Page) {
  return page.evaluate(async () => (await (await fetch('/api/v1/capsules')).json()) as { id: string; title: string }[]);
}

test('查找旧胶囊不改变最近顺序，另一个窗口已收纳的旧结果不会跨区读取',async({page,reports})=>{
  void reports;
  await page.goto('/');
  await createRegion(page,'观象');
  await fresh(page).fill('ab 然后 a-b 🌙');
  await fresh(page).press('Enter');
  await expect(answers(page)).toHaveCount(1);
  await composer(page).fill('月相还没研究完');
  await makeRoom(page,40);
  const previous=await inspect(page);
  const oldest=previous[40];
  await page.reload();
  await expect(currentTitle(page)).toHaveText('观象');
  const locate=async()=>{
    await page.keyboard.press('Meta+k');
    await page.getByRole('combobox',{name:'查找正文'}).fill('a-b');
    const result=page.getByRole('option').filter({hasText:'你 #1'});
    await expect(result.locator('mark')).toHaveText('a-b');
    return result;
  };
  await (await locate()).click();
  await expect(currentTitle(page)).toHaveText(oldest.title);
  await expect(composer(page)).toHaveValue('月相还没研究完');
  await expect(page.locator('.message.user.highlighted')).toHaveCount(1);
  await expect.poll(()=>page.evaluate(()=>Array.from(CSS.highlights.get('evidence') ?? [],String))).toEqual(['a-b']);
  expect(await inspect(page)).toEqual(previous);
  await page.reload();
  await expect(currentTitle(page)).toHaveText('观象');
  await composer(page).fill('原位置的草稿');
  const stale=await locate();
  await page.evaluate(async id=>{
    const {regions}=await (await fetch('/api/v1/regions')).json();
    const response=await fetch('/api/v1/capsules/'+id+'/adopt',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({regionId:regions[0].id}),
    });
    if (!response.ok) throw Error('收纳失败');
  },oldest.id);
  const reads:string[]=[];
  page.on('request',req=>{ if (req.url().includes('/'+oldest.id+'/messages')) reads.push(req.url()); });
  await stale.click();
  await expect(page.getByRole('dialog')).toContainText('这条结果已移动');
  await page.keyboard.press('Escape');
  await expect(currentTitle(page)).toHaveText('观象');
  await expect(composer(page)).toHaveValue('原位置的草稿');
  expect(reads).toEqual([]);
});

test('超过 20 条仍可按标题和正文找回原对话与草稿，收纳和满额退回有回执', async ({ page, reports }) => {
  void reports;
  const name = '最早的灵感';
  await page.goto('/');
  await createRegion(page, '光和影子');
  await expect(rail(page).locator('.capsule-list')).toBeHidden();
  await fresh(page).click();
  const ask = rail(page).getByRole('button', { name: '问', exact: true });
  await expect(ask).toBeDisabled();
  await fresh(page).fill(name);
  await expect(ask).toBeEnabled();
  await fresh(page).press('Enter');
  await expect(answers(page)).toHaveCount(1);
  await send(page, '只在对话中出现的天文钟');
  await composer(page).fill('未发送的两组实验');
  const [first] = await inspect(page);
  await makeRoom(page, 40);
  await page.reload();
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
  await toggle(page).click();
  await expect(recent(page)).toHaveCount(20);
  await expect(recent(page).first()).toContainText('后来的想法 40');
  await expect(historyButton(page)).toHaveText('更早的灵感 · 21');
  await historyButton(page).click();
  const history = earlier(page);
  const recall = history.getByRole('button', { name: '取回并打开 ' + name });
  await expect(recall).toHaveCount(0);
  await history.getByRole('button', { name: '下一页' }).click();
  await expect(recall).toBeVisible();
  const search = history.getByRole('searchbox');
  const sends: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && /messages\?stream|\/intent$|\/capsules$/.test(request.url())) sends.push(request.url());
  });
  await search.fill('最早');
  await expect(history.getByRole('listitem')).toHaveCount(1);
  await search.fill('天文钟');
  await expect(recall).toContainText('天文钟');
  await recall.click();
  await expect(history).toHaveCount(0);
  await expect(currentTitle(page)).toHaveText(name);
  await expect(answers(page)).toHaveCount(2);
  await expect(composer(page)).toHaveValue('未发送的两组实验');
  await expect(recent(page).first()).toHaveAttribute('data-flip', first.id);
  await page.getByRole('button', { name: '放进「光和影子」→' }).click();
  await expect(page.locator('.move-receipt')).toContainText('已收进研究区域');
  await expect(composer(page)).toHaveValue('未发送的两组实验');
  await page.getByRole('button', { name: '退回胶囊', exact: true }).click();
  const back = page.getByRole('dialog', { name: '撤回到灵感胶囊' });
  await expect(back).toContainText('40 条胶囊都会保留');
  await back.getByRole('button', { name: '确认撤回' }).click();
  await expect(page.locator('.move-receipt')).toContainText('已退回灵感胶囊');
  await expect(composer(page)).toHaveValue('未发送的两组实验');
  await expect(answers(page)).toHaveCount(2);
  const all = await inspect(page);
  expect(all).toHaveLength(41);
  expect(all[0].id).toBe(first.id);
  expect(sends).toEqual([]);
});

test('胶囊栏折叠保留输入，清单只停一次 Tab，历史删除需确认', async ({ page, reports }) => {
  void reports;
  await page.goto('/');
  await makeRoom(page, 20);
  await page.reload();
  // 等重载后的清单取回，再验证第 21 条的保留提示。
  await expect(recent(page)).toHaveCount(20);
  await fresh(page).fill('第 21 条来自输入框');
  await fresh(page).press('Enter');
  await expect(historyButton(page)).toContainText('已保留');
  await expect(answers(page)).toHaveCount(1);
  await fresh(page).fill('还在继续输入');
  await toggle(page).click();
  await expect(rail(page).locator('.capsule-list')).toBeHidden();
  await expect(fresh(page)).toHaveValue('还在继续输入');
  await toggle(page).click();
  await expect(recent(page)).toHaveCount(20);
  await expect(rail(page).locator('.capsule-input .capsule-mark, .capsule-row .capsule-mark')).toHaveCount(0);
  await expect(rail(page).locator('.capsule-list button[tabindex="0"]')).toHaveCount(1);
  const first = recent(page).first().locator('.capsule');
  await first.focus();
  await page.keyboard.press('ArrowDown');
  await expect(recent(page).nth(1).locator('.capsule')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  const actions = recent(page).nth(1).getByRole('button', { name: /^胶囊操作/ });
  await expect(actions).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.space-menu').getByRole('button', { name: /^删除灵感胶囊/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(actions).toBeFocused();
  await page.keyboard.press('Home');
  await expect(first).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(rail(page).locator('.capsule-list :focus')).toHaveCount(0);
  await historyButton(page).click();
  const remove = earlier(page).getByRole('button', { name: '删除灵感胶囊 后来的想法 1', exact: true });
  const confirm = page.getByRole('alertdialog', { name: '删除灵感胶囊' });
  await remove.click();
  await expect(confirm).toContainText('未发送的草稿');
  await confirm.getByRole('button', { name: '取消' }).click();
  await expect(remove).toBeVisible();
  expect(await inspect(page)).toHaveLength(21);
  await remove.click();
  await confirm.getByRole('button', { name: '确认删除' }).click();
  await expect(earlier(page)).toContainText('没有更早的灵感了');
  await earlier(page).getByRole('button', { name: '关闭更早的灵感' }).click();
  await expect(historyButton(page)).toHaveCount(0);
  await expect(fresh(page)).toHaveValue('还在继续输入');
  expect(await inspect(page)).toHaveLength(20);
});

test('搜索失败可重试，旧清单取回前重新核对归属，不打开已收进区域的对话', async ({ page, reports }) => {
  void reports;
  await page.goto('/');
  await createRegion(page, '核对旧清单');
  await makeRoom(page, 21);
  const target = (await inspect(page))[20];
  await page.reload();
  await expect(currentTitle(page)).toHaveText('核对旧清单');
  await toggle(page).click();
  await historyButton(page).click();
  const history = earlier(page);
  await page.route('**/api/v1/capsules/search', route => route.fulfill({ status: 503 }), { times: 1 });
  await history.getByRole('searchbox').fill(target.title);
  await history.getByRole('button', { name: '重试' }).click();
  const recall = history.getByRole('button', { name: '取回并打开 ' + target.title });
  await expect(recall).toBeVisible();
  // 模拟另一个窗口在搜索后完成收纳。此窗口不能凭旧的命中结果直接读对话。
  const moved = await page.evaluate(async id => {
    const { regions } = await (await fetch('/api/v1/regions')).json();
    return (await fetch(`/api/v1/capsules/${id}/adopt`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ regionId: regions[0].id }),
    })).ok;
  }, target.id);
  expect(moved).toBe(true);
  const messages: string[] = [];
  page.on('request', request => { if (request.url().includes(`/nodes/${target.id}/messages`)) messages.push(request.url()); });
  await recall.click();
  await expect(history.getByRole('alert')).toContainText('已经放进区域');
  await expect(recall).toHaveCount(0);
  await history.getByRole('button', { name: '关闭更早的灵感' }).click();
  await expect(currentTitle(page)).toHaveText('核对旧清单');
  expect(messages).toEqual([]);
  expect(await inspect(page)).toHaveLength(20);
});
