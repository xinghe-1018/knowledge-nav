import { expect, test, type Page } from '@playwright/test';

/**
 * U11 节点阅读首屏：先给「这是什么、为什么来、下一步」，其余信息仍可展开。
 * 用真实测量流程产生一条自测错点，再进入报告建议的首个节点；不 seed 假数据。
 */

async function pickDirection(page: Page): Promise<void> {
  await page.goto('/entry');
  await page.getByRole('button', { name: '计算机', exact: true }).click();
  await page.getByRole('button', { name: '确认选这个方向' }).click();
  await page.getByRole('button', { name: /下一步/ }).click();
}

async function answerWrongToReport(page: Page): Promise<void> {
  await pickDirection(page);
  await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
  // 与 smoke 的报告用例同一条真实路径：先两题选项、再「不会」，模拟一个需要补的薄弱点。
  const next = page.getByRole('button', { name: '下一题' });
  const view = page.getByRole('button', { name: '查看边界报告' });
  const finish = page.getByRole('button', { name: '结束并看报告' });
  const firstOption = page.locator('main div.grid button').first();
  const dontKnow = page.getByRole('button', { name: '不会', exact: true });
  const feedbackPoll = async (): Promise<void> => {
    await expect
      .poll(async () => (await next.count()) + (await view.count()) + (await finish.count()), { timeout: 10000 })
      .toBeGreaterThan(0);
  };
  for (let step = 0; step < 2; step += 1) {
    if ((await view.count()) > 0) break;
    await expect.poll(async () => (await firstOption.count()) > 0 && (await firstOption.isEnabled()), { timeout: 15000 }).toBe(true);
    await firstOption.click();
    await feedbackPoll();
    if (await view.count()) break;
    if (await next.count()) await next.first().click();
  }
  if ((await view.count()) === 0 && (await finish.count()) === 0) {
    await expect.poll(async () => (await dontKnow.count()) > 0 && (await dontKnow.isEnabled()), { timeout: 15000 }).toBe(true);
    await dontKnow.click();
    await feedbackPoll();
  }
  if (await view.count()) await view.first().click();
  else await finish.first().click();
  await expect(page.getByRole('heading', { name: '认知边界报告' })).toBeVisible();
}
test.use({ viewport: { width: 1440, height: 1000 } });

test('U11 首屏先给标题、一个主状态和下一步；历史与元数据展开后还在；读完能一屏做判断', async ({ page }) => {
  await answerWrongToReport(page);
  await expect(page.getByRole('heading', { name: '错点分析' })).toBeVisible();
  await page.getByRole('button', { name: '进入', exact: true }).first().click();
  await expect(page).toHaveURL(/\/node\//);
  await expect(page.getByRole('heading', { name: '来源' })).toBeVisible({ timeout: 15000 });
  const article = page.locator('article');
  const titleBox = await article.locator('h1').boundingBox();
  expect(titleBox).not.toBeNull();
  expect(titleBox!.y).toBeLessThan(300);
  await expect(article.getByText(/当前掌握：/)).toBeVisible();
  await expect(article.getByText(/上次自测有 \d+ 处没答对；先读正文，读完后在文末重新判断。/)).toBeVisible();
  const meta = article.locator('details').filter({ hasText: '更多状态与学习记录' }).first();
  await expect(meta).toBeVisible();
  await expect(meta).not.toHaveAttribute('open', '');
  await expect(meta.locator('summary')).toContainText('自测错点 ×');
  // 默认折叠：历史的大错点卡与审计/难度等徽章不会占据首屏
  await expect(article.getByText(/这关你自测时栽过/)).toBeHidden();
  await expect(article.getByText(/^粒度 /)).toBeHidden();
  await expect(article.getByRole('img', { name: /^难度 / }).first()).toBeHidden();
  await expect(article.getByRole('button', { name: '理解', exact: true })).not.toBeInViewport();

  // 展开后可找到全部旧入口、难度/学科信息与错因/重练入口
  await meta.locator('summary').click();
  await expect(meta.getByText(/^粒度 /)).toBeVisible();
  await expect(meta.getByRole('img', { name: /^难度 / }).first()).toBeVisible();
  await expect(meta.getByText(/这关你自测时栽过/)).toBeVisible();
  await expect(meta.getByRole('button', { name: '回看那次报告' })).toBeVisible();
  await expect(meta.getByRole('button', { name: '错题本重练' })).toBeVisible();
  await expect(meta.getByRole('progressbar')).toBeVisible();

  // 判断栏已经移到正文之后、来源之前；滚到读完后，整组主操作都在当前一屏里
  const markBeforeSources = await page.evaluate(() => {
    const mark = document.getElementById('node-mark');
    const sourceHeading = Array.from(document.querySelectorAll('article h2')).find((el) => el.textContent === '来源');
    return mark !== null && sourceHeading !== undefined && (mark.compareDocumentPosition(sourceHeading) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  });
  expect(markBeforeSources).toBe(true);
  await page.locator('#node-mark').scrollIntoViewIfNeeded();
  const markBox = await page.locator('#node-mark').evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, viewport: window.innerHeight };
  });
  expect(markBox.top).toBeGreaterThanOrEqual(0);
  expect(markBox.bottom).toBeLessThanOrEqual(markBox.viewport + 1);
  await expect(page.getByRole('button', { name: '理解', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '读完了，现在怎么看？' })).toBeVisible();
});
