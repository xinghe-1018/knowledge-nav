import { expect, test, type Page } from '@playwright/test';

/**
 * UX P1 回归（U4 / U5）：
 * - 给自己下判断是幂等的：重复点击不多记一笔；改选替换当前判断但保留 quiz 历史；一次可撤销。
 * - R 换候选后能看回上一批那几条；Ctrl+R 与文本框里的 R 不抢。
 */

type MarkState = {
  mastery: string;
  confidence: number;
  theta: number;
  lastVisitedAt: number;
  evidence: Array<{ source: string; detail: string; at: number; delta?: { mastery?: string } }>;
};

async function pickDirection(page: Page, labels: string[] = ['计算机']): Promise<void> {
  await page.goto('/entry');
  for (const label of labels) {
    await page.getByRole('button', { name: label, exact: true }).click();
    await page.getByRole('button', { name: '确认选这个方向' }).click();
  }
  await page.getByRole('button', { name: /下一步/ }).click();
}

async function answerUntilReport(page: Page): Promise<void> {
  for (let step = 0; step < 14; step += 1) {
    if (await page.getByRole('heading', { name: '认知边界报告' }).count()) return;
    const viewReport = page.getByRole('button', { name: '查看边界报告' });
    if (await viewReport.count()) {
      await viewReport.first().click();
      await expect(page.getByRole('heading', { name: '认知边界报告' })).toBeVisible();
      return;
    }
    const next = page.getByRole('button', { name: '下一题' });
    if (await next.count()) {
      await next.first().click();
      await expect(next).toHaveCount(0);
      continue;
    }
    const end = page.getByRole('button', { name: '结束并看报告' });
    if (await end.count()) {
      await end.first().click();
      await expect(page.getByRole('heading', { name: '认知边界报告' })).toBeVisible();
      return;
    }
    const shortAnswer = page.getByLabel('简答作答');
    if (await shortAnswer.count()) {
      await shortAnswer.fill('它描述一类问题及其解决思路，需要先明确前提与适用条件。');
      await page.getByRole('button', { name: '提交' }).click();
      await expect(page.getByRole('button', { name: '提交' })).toHaveCount(0);
      continue;
    }
    const options = page.locator('main div.grid button');
    if (await options.count()) {
      await options.first().click();
      await expect(options.first()).toBeDisabled();
      continue;
    }
    return;
  }
}

async function enterFirstNode(page: Page): Promise<string> {
  await pickDirection(page);
  await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
  await answerUntilReport(page);
  await page.getByRole('button', { name: '进入' }).first().click();
  await expect(page).toHaveURL(/\/node\//);
  await expect(page.locator('main h1').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: '来源' })).toBeVisible();
  return decodeURIComponent(new URL(page.url()).pathname.split('/').pop() ?? '');
}

async function readState(page: Page, nodeId: string): Promise<MarkState> {
  return page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('knowledge-nav');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('states', 'readonly');
        const request = tx.objectStore('states').get(id);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result as MarkState);
      });
    } finally {
      db.close();
    }
  }, nodeId);
}

function exploreAside(page: Page) {
  return page.locator('aside').filter({ has: page.getByRole('heading', { name: '继续探索' }) });
}

async function candidateLabels(page: Page): Promise<string[]> {
  return (await exploreAside(page).locator('.truncate.text-sm.font-medium').allInnerTexts()).map((text) => text.trim());
}

test.describe('UX P1 回归（U4 / U5）', () => {
  test('U4 判断幂等、改选替换、单次撤销、旧测验仍可查', async ({ page }) => {
    test.setTimeout(60000);
    const nodeId = await enterFirstNode(page);
    await expect.poll(async () => (await readState(page, nodeId))?.evidence?.length ?? 0).toBeGreaterThan(0);
    const before = await readState(page, nodeId);
    const quizzes = before.evidence.filter((item) => item.source === 'quiz' && item.delta?.mastery !== undefined && item.delta.mastery !== 'unknown');
    expect(quizzes.length).toBeGreaterThan(0);
    const quizLabel: Record<string, string> = { understood: '理解', blurry: '模糊', confused: '混淆', applied: '会用' };
    const quizText = '此前测验：' + (quizLabel[quizzes[quizzes.length - 1].delta!.mastery!] ?? '');
    await expect(page.getByText(new RegExp(quizText))).toBeVisible();

    const understand = page.getByRole('button', { name: '理解', exact: true });
    const confused = page.getByRole('button', { name: '没懂', exact: true });
    await understand.click();
    await expect(understand).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('status').filter({ hasText: '已记为「理解」' })).toBeVisible();
    const afterFirst = await readState(page, nodeId);
    expect(afterFirst.evidence.length).toBe(before.evidence.length + 1);

    // 再按一次：同一判断是无操作，连证据条数都不变。
    await understand.click();
    await expect(page.getByText('现在已是「理解」，这次没有再重复记一笔。')).toBeVisible();
    const afterSecond = await readState(page, nodeId);
    expect(afterSecond.evidence.length).toBe(afterFirst.evidence.length);
    expect(afterSecond.evidence.filter((item) => item.source === 'user-mark')).toHaveLength(1);
    expect(afterSecond).toEqual(afterFirst);

    // 改选：替换自己的判断，但不是往证据里不断追加；测验这条仍在。
    const beforeSwitch = await readState(page, nodeId);
    await confused.click();
    await expect(confused).toHaveAttribute('aria-pressed', 'true');
    await expect(understand).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByRole('status').filter({ hasText: '已把判断从「理解」改为「没懂」' })).toBeVisible();
    await expect(page.getByText(new RegExp(quizText))).toBeVisible();
    const afterSwitch = await readState(page, nodeId);
    expect(afterSwitch.evidence.filter((item) => item.source === 'user-mark')).toHaveLength(1);
    expect(afterSwitch.evidence.length).toBe(beforeSwitch.evidence.length);
    expect(afterSwitch.evidence.filter((item) => item.source === 'quiz')).toEqual(beforeSwitch.evidence.filter((item) => item.source === 'quiz'));

    // 撤销：恢复改选前完整的 state（不只是按钮）。
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(understand).toHaveAttribute('aria-pressed', 'true');
    await expect(confused).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByText('已撤销这次标记，恢复到点击前的学习状态。')).toBeVisible();
    expect(await readState(page, nodeId)).toEqual(beforeSwitch);
  });

  test('U5 R 换批可原样看回；Ctrl+R 和文本框 R 不换批', async ({ page }) => {
    test.setTimeout(60000);
    await enterFirstNode(page);
    await expect.poll(async () => (await candidateLabels(page)).length).toBe(5);
    const first = await candidateLabels(page);

    await page.keyboard.press('r');
    await expect(page.getByRole('button', { name: '看回上一批' })).toBeVisible();
    await expect.poll(async () => JSON.stringify(await candidateLabels(page))).not.toBe(JSON.stringify(first));
    expect(await candidateLabels(page)).toHaveLength(5);

    await page.getByRole('button', { name: '看回上一批' }).click();
    await expect(page.getByRole('button', { name: '看回上一批' })).toHaveCount(0);
    expect(await candidateLabels(page)).toEqual(first);

    // 带 Ctrl 的 R 不是应用命令：不 preventDefault、不换批。Edge 的 headless CDP 键盘不会触发
    // 浏览器级刷新加速键，所以刷新语义由 page.reload() 这条路单独验。
    const ctrlNotConsumed = await page.evaluate(() => {
      const event = new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', ctrlKey: true, bubbles: true, cancelable: true });
      window.dispatchEvent(event);
      return !event.defaultPrevented;
    });
    expect(ctrlNotConsumed).toBe(true);
    await page.waitForTimeout(500);
    await expect(page.getByRole('button', { name: '看回上一批' })).toHaveCount(0);
    expect(await candidateLabels(page)).toEqual(first);

    await page.reload();
    await expect(page.getByRole('heading', { name: '来源' })).toBeVisible();
    await expect.poll(async () => (await candidateLabels(page)).length).toBe(5);
    expect(await candidateLabels(page)).toEqual(first);
    await expect(page.getByRole('button', { name: '看回上一批' })).toHaveCount(0);

    await page.getByRole('button', { name: '纠错', exact: true }).click();
    const textarea = page.getByLabel('纠错内容');
    await textarea.type('r');
    await expect(textarea).toHaveValue('r');
    await page.waitForTimeout(300);
    expect(await candidateLabels(page)).toEqual(first);
    await expect(page.getByRole('button', { name: '看回上一批' })).toHaveCount(0);
  });
});
