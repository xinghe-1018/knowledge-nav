import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';

/**
 * UX 修复回归（U2 / U3）：
 * - U2：空自述不冒充「模型失败」、不丢方向/原文；成功后清掉 sessionStorage 草稿。
 * - U3：四个确认框的初始焦点、背景 inert、Tab 首尾循环、Esc 关闭还焦点。
 */

async function pickDirection(page: Page, labels: string[] = ['计算机']): Promise<void> {
  await page.goto('/entry');
  for (const label of labels) {
    await page.getByRole('button', { name: label, exact: true }).click();
    await page.getByRole('button', { name: '确认选这个方向' }).click();
  }
  await page.getByRole('button', { name: /下一步/ }).click();
}

async function gotoSettingsData(page: Page): Promise<void> {
  await page.goto('/settings');
  const tab = page.getByRole('tab', { name: '数据' });
  if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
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

async function dialogHasFocus(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const node = document.querySelector('[role="dialog"]');
    return node !== null && node.contains(document.activeElement);
  });
}

/** 「导出」按钮在数据卡片工具栏里；模态框打开后它必须落在 inert 背景子树内。 */
async function exportButtonInert(page: Page): Promise<boolean> {
  return page.locator('button').filter({ hasText: /^导出$/ }).first().evaluate((el) => el.closest('[inert]') !== null);
}

test.describe('UX 修复回归（U2 / U3）', () => {
  test('U2 空自述留在本页；返回/刷新保留方向与原文；确认成功后清草稿', async ({ page }) => {
    await pickDirection(page);
    const heading = page.getByRole('heading', { name: '第 2 步 · 诊断知识边界' });
    await expect(heading).toBeVisible();

    const field = page.locator('#entry-self-report');
    const go = page.getByRole('button', { name: '进入自述确认' });
    await go.click();

    // 空自述：不跳转、不冒充网络失败；焦点回到字段并给出可读错误。
    await expect(page).toHaveURL(/\/entry$/);
    await expect(heading).toBeVisible();
    await expect(field).toBeFocused();
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#entry-self-report-hint')).toHaveAttribute('role', 'alert');
    await expect(page.locator('#entry-self-report-hint')).toContainText('至少 4 个字');
    await expect(page.getByRole('button', { name: '跳过自述，直接小测' })).toBeVisible();

    const report = '我平时写过一点 Python，但说不清变量、循环和函数之间的关系。';
    await field.fill(report);
    await expect(field).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#entry-self-report-hint')).toHaveAttribute('id', 'entry-self-report-hint');
    await expect(page.locator('#entry-self-report-hint')).toContainText('至少写 4 个字');

    await go.click();
    await expect(page).toHaveURL(/\/onboarding\?/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('自述确认');
    await expect(page.getByText(/抽取到的概念/)).toBeVisible();

    // 浏览器返回：方向与原文都还在，不再回到空白第 2 步。
    await page.goBack();
    await expect(page).toHaveURL(/\/entry$/);
    await expect(heading).toBeVisible();
    await expect(field).toHaveValue(report);
    await expect(page.getByText('基准方向：').locator('..')).toContainText('计算机');
    const stored = await page.evaluate(() => window.sessionStorage.getItem('kn.entry-draft.v1'));
    expect(JSON.parse(stored ?? '{}')).toMatchObject({ step: 2, report });
    expect(JSON.parse(stored ?? '{}').path).toContain('计算机');

    // 整页刷新后仍能从本次会话草稿恢复（只在 sessionStorage，不写库/不导出）。
    await page.reload();
    await expect(heading).toBeVisible();
    await expect(page.locator('#entry-self-report')).toHaveValue(report);
    await expect(page.getByText('基准方向：').locator('..')).toContainText('计算机');

    // 再次正向走通；确认成功后草稿应被清掉，避免下次回来还塞着旧自述。
    await page.getByRole('button', { name: '进入自述确认' }).click();
    await expect(page.getByText(/抽取到的概念/)).toBeVisible();
    await page.getByRole('button', { name: /确认，开始小测量/ }).click();
    await expect(page).toHaveURL(/entry=self-report/);
    await expect.poll(() => page.evaluate(() => window.sessionStorage.getItem('kn.entry-draft.v1'))).toBeNull();
  });

  test('U3 清空确认：初始焦点、背景 inert、Tab 循环、Esc 还焦点（跨两步仍留在框内）', async ({ page }) => {
    await gotoSettingsData(page);
    const trigger = page.getByRole('button', { name: '清空工作副本' });
    await expect(trigger).toBeVisible();
    await trigger.click();

    const first = page.getByRole('dialog', { name: '清空工作副本？' });
    await expect(first).toBeVisible();
    await expect(first).toBeFocused();
    await expect(first).toHaveAttribute('aria-labelledby', 'clear-dialog-title');
    await expect(first.getByRole('heading', { name: '清空工作副本？' })).toHaveAttribute('id', 'clear-dialog-title');
    await expect.poll(() => exportButtonInert(page)).toBe(true);

    await page.keyboard.press('Tab');
    await expect(first.getByRole('button', { name: '取消', exact: true })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(first.getByRole('button', { name: '继续', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(first.getByRole('button', { name: '取消', exact: true })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(first.getByRole('button', { name: '继续', exact: true })).toBeFocused();

    // 进入第二步后原按钮卸载，焦点必须仍被拉回框内。
    await page.keyboard.press('Enter');
    const second = page.getByRole('dialog', { name: '再次确认清空' });
    await expect(second).toBeVisible();
    await expect(second).toHaveAttribute('aria-labelledby', 'clear-dialog-title');
    await expect(second).toBeFocused();
    await expect.poll(() => dialogHasFocus(page)).toBe(true);

    await page.keyboard.press('Tab');
    await expect(second.getByRole('button', { name: '取消', exact: true })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(second.getByRole('button', { name: '确认清空', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(second.getByRole('button', { name: '取消', exact: true })).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect.poll(() => exportButtonInert(page)).toBe(false);
  });

  test('U3 恢复备份：初始焦点、背景 inert、Tab 围在框内、Esc 还焦点', async ({ page }) => {
    await gotoSettingsData(page);
    const trigger = page.getByRole('button', { name: '恢复备份' });
    await expect(trigger).toBeVisible();
    await trigger.click();

    const box = page.getByRole('dialog', { name: '恢复覆盖前备份' });
    await expect(box).toBeVisible();
    await expect(box).toBeFocused();
    await expect(box).toHaveAttribute('aria-labelledby', 'restore-backup-dialog-title');
    await expect(box.getByRole('heading', { name: '恢复覆盖前备份' })).toHaveAttribute('id', 'restore-backup-dialog-title');
    await expect(page.getByText(/尚无覆盖前备份/)).toBeVisible();
    await expect.poll(() => exportButtonInert(page)).toBe(true);

    await page.keyboard.press('Tab');
    await expect(box.getByRole('button', { name: '关闭', exact: true })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(box.getByRole('button', { name: '关闭', exact: true })).toBeFocused();
    await expect.poll(() => dialogHasFocus(page)).toBe(true);

    await page.keyboard.press('Escape');
    await expect(box).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect.poll(() => exportButtonInert(page)).toBe(false);
  });

  test('U3 导入确认：文件选择后仍聚焦框内，Tab 循环、Esc 把焦点还给导入按钮', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __uxExportText?: string | null };
      w.__uxExportText = null;
      const createObjectURL = URL.createObjectURL.bind(URL);
      URL.createObjectURL = ((obj: Blob | MediaSource) => {
        if (typeof Blob !== 'undefined' && obj instanceof Blob) {
          void obj.text().then((text) => { w.__uxExportText = text; });
        }
        return createObjectURL(obj);
      }) as typeof URL.createObjectURL;
    });

    await gotoSettingsData(page);
    const importButton = page.getByRole('button', { name: '导入', exact: true });
    await expect(importButton).toBeVisible();

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: '导出', exact: true }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^knowledge-nav-\d{8}-\d{4}\.json$/);
    await expect.poll(async () => page.evaluate(() => (window as unknown as { __uxExportText?: string | null }).__uxExportText ?? null), { timeout: 10000 }).not.toBeNull();
    const raw = await page.evaluate(() => (window as unknown as { __uxExportText?: string | null }).__uxExportText ?? '');
    const filePath = test.info().outputPath('ux-import.json');
    writeFileSync(filePath, raw, 'utf8');

    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), importButton.click()]);
    await chooser.setFiles(filePath);

    const box = page.getByRole('dialog', { name: '导入确认' });
    await expect(box).toBeVisible();
    await expect(box).toBeFocused();
    await expect(box).toHaveAttribute('aria-labelledby', 'import-dialog-title');
    await expect(box.getByRole('heading', { name: '导入确认' })).toHaveAttribute('id', 'import-dialog-title');
    await expect.poll(() => exportButtonInert(page)).toBe(true);

    await page.keyboard.press('Tab');
    await expect(box.getByRole('button', { name: '取消', exact: true })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(box.getByRole('button', { name: '覆盖导入', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(box.getByRole('button', { name: '取消', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(box.getByRole('button', { name: '合并导入', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(box.getByRole('button', { name: '覆盖导入', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(box.getByRole('button', { name: '取消', exact: true })).toBeFocused();

    // 取消不导入；焦点必须回到打开文件选择器的「导入」，不是隐藏 input 或 body。
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(importButton).toBeFocused();
    await expect.poll(() => exportButtonInert(page)).toBe(false);
  });

  test('U3 知识树合并确认：初始焦点、背景 inert、Tab 循环、Esc 还焦点给合并按钮', async ({ page }) => {
    test.setTimeout(60000);
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await answerUntilReport(page);
    await page.getByRole('button', { name: '进入' }).first().click();
    await expect(page.getByText('继续探索')).toBeVisible();

    const candidates = page.locator('aside button').filter({ has: page.locator('span.h-6') });
    const childLabel = (await page.locator('aside .truncate.text-sm.font-medium').first().innerText()).trim();
    await candidates.first().click();
    await expect(page.locator('main h1').first()).toContainText(childLabel);

    await page.getByRole('link', { name: '知识树' }).click();
    await expect(page).toHaveURL(/\/tree$/);
    await expect(page.locator('.react-flow__node').first()).toBeVisible();

    const flowNode = (label: string) => page.locator('.react-flow__node').filter({ has: page.getByText(label, { exact: true }) });
    await page.getByRole('button', { name: '合并重复节点' }).click();
    await expect(page.getByText('合并模式：')).toBeVisible();
    await flowNode(childLabel).first().click();
    await flowNode('计算机').first().click();

    const box = page.getByRole('dialog', { name: '合并重复节点' });
    await expect(box).toBeVisible();
    await expect(box).toBeFocused();
    await expect(box).toHaveAttribute('aria-labelledby', 'merge-dialog-title');
    await expect(box.getByRole('heading', { name: '合并重复节点' })).toHaveAttribute('id', 'merge-dialog-title');
    await expect.poll(() => page.locator('.react-flow__node').first().evaluate((el) => el.closest('[inert]') !== null)).toBe(true);

    await page.keyboard.press('Tab');
    await expect(box.getByRole('button', { name: '取消', exact: true })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(box.getByRole('button', { name: '确认合并', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(box.getByRole('button', { name: '取消', exact: true })).toBeFocused();

    // 图谱节点是不可聚焦的 div；取消后必须回到打开流程的合并模式按钮，而不是 body。
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const mergeModeButton = page.getByRole('button', { name: '退出合并' });
    await expect(mergeModeButton).toBeFocused();
    await expect(page.getByText('合并模式：')).toBeVisible();
    await expect.poll(() => page.locator('.react-flow__node').first().evaluate((el) => el.closest('[inert]') !== null)).toBe(false);
  });
});
