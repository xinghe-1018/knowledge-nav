import { expect, test, type Page } from '@playwright/test';

/**
 * e2e（OUTLINE §12）：mock 模式下走真实业务链路，不依赖任何 /demo 假数据。
 * 覆盖：入口向导双路径 → 自适应测量 → 边界报告 → 节点内容/候选 → 术语 → 知识树
 * → 持久化恢复 → 设置/导出导入。全流程不烧真 token（mockMode 默认开）。
 */

/** 入口页：选方向（可选逐级细分）→ 第 2 步。 */
async function pickDirection(page: Page, labels: string[] = ['计算机']): Promise<void> {
  await page.goto('/entry');
  for (const label of labels) {
    await page.getByRole('button', { name: label, exact: true }).click();
    // 详情门（m01661）：点胶囊先出 T11 详情，确认后才进路径
    await page.getByRole('button', { name: '确认选这个方向' }).click();
  }
  await page.getByRole('button', { name: /下一步/ }).click();
}

/** 自适应测量：逐题作答直到出现边界报告（或提前结束）。 */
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

/** 设置页分组（M8.2）：默认「模型」不写 hash；其它分组写 #learn / #data / #cost / #about。 */
type SettingsTab = 'model' | 'learn' | 'data' | 'cost' | 'about';
const SETTINGS_TAB_LABEL: Record<SettingsTab, string> = {
  model: '模型', learn: '学习', data: '数据', cost: '成本', about: '关于',
};
async function gotoSettingsTab(page: Page, tab: SettingsTab): Promise<void> {
  await page.goto('/settings');
  const button = page.getByRole('tab', { name: SETTINGS_TAB_LABEL[tab] });
  if (!(await button.getAttribute('aria-selected')) || (await button.getAttribute('aria-selected')) !== 'true') {
    await button.click();
  }
  await expect(button).toHaveAttribute('aria-selected', 'true');
}

test.describe('路由与外壳', () => {
  test('根路径重定向到 /entry', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/entry$/);
  });

  test('入口 / 知识树 / 设置 三页可渲染并客户端跳转', async ({ page }) => {
    await page.goto('/entry');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('入口');
    await page.getByRole('link', { name: '知识树' }).click();
    await expect(page).toHaveURL(/\/tree$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('知识树');
    await page.getByRole('link', { name: '设置' }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('设置');
  });

  test('未知路由显示 404 兜底', async ({ page }) => {
    await page.goto('/nope');
    await expect(page.getByText('页面不存在').first()).toBeVisible();
  });

  test('知识树空态给出回入口的引导', async ({ page }) => {
    await page.goto('/tree');
    await expect(page.getByText('知识树还是空的')).toBeVisible();
  });
});

test.describe('入口向导（H1 双入口）', () => {
  test('直选路径：选方向 → 直接小测 → 进入测量页', async ({ page }) => {
    await pickDirection(page);
    await expect(page.getByText('基准方向：')).toBeVisible();
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await expect(page).toHaveURL(/\/quiz\?direction=/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('自适应小测量');
    await expect(page.getByText('直选路径').first()).toBeVisible();
    await expect(page.getByText('已答').first()).toBeVisible();
  });

  test('自述路径：自述 → 抽取概念确认 → 带自述路径进测量', async ({ page }) => {
    await pickDirection(page, ['数学']);
    await page.getByRole('button', { name: '用示例填充' }).click();
    await page.getByRole('button', { name: '进入自述确认' }).click();
    await expect(page).toHaveURL(/\/onboarding\?direction=/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('自述确认');
    await expect(page.getByText(/抽取到的概念/)).toBeVisible();
    await page.getByRole('button', { name: /确认，开始小测量/ }).click();
    await expect(page).toHaveURL(/entry=self-report/);
    await expect(page.getByText('自述路径').first()).toBeVisible();
  });

  test('方向详情门：点方向先出详细说明，确认后才进路径（m01661）', async ({ page }) => {
    await page.goto('/entry');
    await page.getByRole('button', { name: '计算机', exact: true }).click();
    const region = page.getByRole('region', { name: '方向详情：计算机' });
    await expect(region).toBeVisible();
    await expect(region.getByText('你会碰到')).toBeVisible();
    await expect(region.getByText('打完这关你能')).toBeVisible();
    // 未确认前不算选中
    await expect(page.getByText('尚未选择方向')).toBeVisible();
    await page.getByRole('button', { name: '换一个' }).click();
    await expect(region).toHaveCount(0);
    await page.getByRole('button', { name: '计算机', exact: true }).click();
    await page.getByRole('button', { name: '确认选这个方向' }).click();
    await expect(region).toHaveCount(0);
    await expect(page.getByText('已选到')).toBeVisible();
  });

  test('方向可逐级细分，第二步以所选子方向为基准', async ({ page }) => {
    await pickDirection(page, ['计算机', '人工智能', '机器学习']);
    await expect(page.getByText('计算机 / 人工智能 / 机器学习')).toBeVisible();
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await expect(page).toHaveURL(/direction=%E6%9C%BA%E5%99%A8%E5%AD%A6%E4%B9%A0/);
    await expect(page.getByText('计算机 / 人工智能 / 机器学习').first()).toBeVisible();
  });
});

test.describe('测量 → 边界报告 → 内容 → 候选（核心闭环）', () => {
  test('走完测量并得到可进入的报告，进入节点后出现正文与候选', async ({ page }) => {
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await answerUntilReport(page);
    await expect(page.getByRole('heading', { name: '认知边界报告' })).toBeVisible();
    await expect(page.getByText('各概念掌握度')).toBeVisible();
    await expect(page.getByText('建议从这里开始')).toBeVisible();

    await page.getByRole('button', { name: '进入' }).first().click();
    await expect(page).toHaveURL(/\/node\//);
    await expect(page.locator('main h1').first()).toContainText('计算机');
    await expect(page.getByText('继续探索')).toBeVisible();
    await expect(page.getByRole('heading', { name: '来源' })).toBeVisible();
    // 辅助理解的例子（m07570）：每个知识点正文前固定一张例子卡（类比 / 实例 / 文字示意）
    const example = page.locator('[data-example]').first();
    await expect(example).toBeVisible();
    await expect(example).toContainText('先看个例子');
    await expect(example.locator('p').nth(1)).not.toBeEmpty();
    // 候选卡片：编号 + 关系标签（m08325 删掉「候选只是预节点」那句小字说明）
    // 游戏化 HUD：XP 条（progressbar）随 U11 收进「更多状态与学习记录」，展开后还在；顶栏等级徽章仍常驻
    const stateDetails = page.locator('article details').filter({ hasText: '更多状态与学习记录' }).first();
    await expect(stateDetails.getByRole('progressbar')).toBeHidden();
    await stateDetails.locator('summary').click();
    await expect(stateDetails.getByRole('progressbar')).toBeVisible();
    await expect(page.getByText(/Lv\.\d/).first()).toBeVisible();
    const candidate = page.locator('aside button').nth(1);
    await expect(candidate).toBeVisible();
  });

  test('点候选生成新节点并压栈，回退可回到上一节点（H6 只退视图）', async ({ page }) => {
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await answerUntilReport(page);
    await page.getByRole('button', { name: '进入' }).first().click();
    await expect(page.getByText('继续探索')).toBeVisible();

    const candidates = page.locator('aside button').filter({ has: page.locator('span.h-6') });
    expect(await candidates.count()).toBeGreaterThan(0);
    const firstLabel = (await page.locator('aside .truncate.text-sm.font-medium').first().innerText()).trim();
    await candidates.first().click();
    await expect(page.locator('main h1').first()).toContainText(firstLabel);
    await expect(page.getByRole('button', { name: '回退' })).toBeVisible();
    await page.getByRole('button', { name: '回退' }).click();
    await expect(page.locator('main h1').first()).toContainText('计算机');
  });

  test('节点页刷新后从本机工作副本恢复（不重生成内容）', async ({ page }) => {
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await answerUntilReport(page);
    await page.getByRole('button', { name: '进入' }).first().click();
    await expect(page.locator('main h1').first()).toContainText('计算机');
    await expect(page.getByRole('heading', { name: '来源' })).toBeVisible();

    // write-through（§10）：突变后立刻整页刷新也必须恢复，不靠手动 pagehide/等待掩盖。
    await page.reload();
    await expect(page.locator('main h1').first()).toContainText('计算机');
    await expect(page.getByRole('heading', { name: '来源' })).toBeVisible();
    await expect(page.getByText('访问').first()).toContainText('次');
  });
});

test.describe('快速整页导航不丢工作副本（write-through 回归）', () => {
  test('进入节点后立刻整页跳知识树/跳回节点，数据仍在', async ({ page }) => {
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await answerUntilReport(page);
    await page.getByRole('button', { name: '进入' }).first().click();
    await expect(page.locator('main h1').first()).toContainText('计算机');
    const nodeUrl = page.url();

    // 不等 debounce：立即整页导航（等价于用户快速点链接后刷新/关标签再开）
    await page.goto('/tree');
    await expect(page.locator('.react-flow__node').first()).toBeVisible();
    await expect(page.getByText(/共 \d+ · 已学/)).toBeVisible();

    await page.goto(nodeUrl);
    await expect(page.locator('main h1').first()).toContainText('计算机');
    await expect(page.getByRole('heading', { name: '来源' })).toBeVisible();
  });

  test('改主题后立刻整页导航，暗色与学习记录都保留', async ({ page }) => {
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await answerUntilReport(page);
    await page.getByRole('button', { name: '进入' }).first().click();
    await expect(page.getByText('继续探索')).toBeVisible();

    await gotoSettingsTab(page, 'learn');
    await page.getByLabel('主题').selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.goto('/entry');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.goto('/tree');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('.react-flow__node').first()).toBeVisible();
  });
});

test.describe('知识树与谱系', () => {
  test('跑完一次闭环后知识树出现节点与统计', async ({ page }) => {
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await answerUntilReport(page);
    await page.getByRole('button', { name: '进入' }).first().click();
    await expect(page.getByText('继续探索')).toBeVisible();

    await page.getByRole('link', { name: '知识树' }).click();
    await expect(page).toHaveURL(/\/tree$/);
    await expect(page.locator('.react-flow__node').first()).toBeVisible();
    await expect(page.getByText(/共 \d+ · 已学/)).toBeVisible();
  });

  test('节点页打开谱系：用「学习记录 / 掌握度分布」，不再混用抽屉与内部口径', async ({ page }) => {
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await answerUntilReport(page);
    await page.getByRole('button', { name: '进入' }).first().click();
    await expect(page.getByText('继续探索')).toBeVisible();

    await page.getByRole('button', { name: '谱系' }).click();
    const panel = page.getByRole('complementary', { name: '我的谱系' });
    await expect(page.getByRole('heading', { name: '我的谱系' })).toBeVisible();
    await expect(panel.getByText(/学习记录/)).toBeVisible();
    await expect(panel.getByText(/掌握度分布（共 \d+ 个 · 打开过 \d+ 个）/)).toBeVisible();
    // 学习记录先给摘要（小测几次·答对几道 / 打开几次），逐条明细折叠在「全部记录」里（m08649）
    await expect(panel.getByText(/小测 \d+ 次/)).toBeVisible();
    // 摘要胶囊（上面「看过 · 打开 1 次 · 把握 58%」那行也有同样的字，按胶囊容器定位）
    await expect(panel.locator('span.rounded-full').filter({ hasText: /打开 \d+ 次/ })).toBeVisible();
    // 明细默认折叠：文字在 DOM 里但不可见（折叠状态下不该占版面）
    await expect(panel.getByText('打开了这个知识点')).toBeHidden();
    await panel.getByText(/全部记录（\d+）/).click();
    // 展开后是给人看的中文：打开了这个知识点；不出现英文枚举 / θ / 毫秒 / d3 这类内部口径（m08500）
    await expect(panel.getByText('打开了这个知识点').first()).toBeVisible();
    await expect(panel.getByText(/抽屉|证据时间线|打开节点内容页|θ=|\d+ms/)).toHaveCount(0);
    // 面板里只有一个名字：谱系（收起按钮不再写「收起抽屉」）
    await expect(panel.getByRole('button', { name: '收起谱系' })).toBeVisible();
    await expect(panel.getByRole('button', { name: '收起抽屉' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('heading', { name: '我的谱系' })).toBeHidden();
  });
});

test.describe('知识树层级与密度（m02962）', () => {
  test('正文关键词下钻会记录父子关系，树上不重叠、标签不被截断', async ({ page }) => {
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await answerUntilReport(page);
    await page.getByRole('button', { name: '进入' }).first().click();
    await expect(page.getByText('继续探索')).toBeVisible();

    // 点正文里的关键词下钻两次 → 记录父子（原先只建节点、不建边，树里全成孤根）
    const kw = page.locator('article .kn-capsule button');
    if (await kw.count()) {
      await kw.first().click();
      await expect(page.locator('main h1').first()).not.toHaveText(/计算机$/);
      await page.waitForTimeout(800);
    }

    await page.getByRole('link', { name: '知识树' }).click();
    await expect(page.locator('.react-flow__node').first()).toBeVisible();
    await page.waitForTimeout(600);

    // 1) 有层级边（不是一堆互不相干的根）
    expect(await page.locator('.react-flow__edge').count()).toBeGreaterThan(0);

    // 2) 卡片互不重叠（布局宽度必须等于 DOM 实际宽度，否则同层会压在一起）
    const boxes = await page.locator('.react-flow__node').evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      }),
    );
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        expect(overlapX > 1 && overlapY > 1).toBe(false);
      }
    }

    // 3) 标签没被挤成省略号
    const truncated = await page.locator('.react-flow__node .truncate').evaluateAll((els) =>
      els.filter((el) => el.scrollWidth - el.clientWidth > 1).length,
    );
    expect(truncated).toBe(0);

    // 4) 范围角标存在（有后代的节点显示 ↓N）
    await expect(page.getByLabel(/往下还有 \d+ 个概念/).first()).toBeVisible();

    // 5) 层级分类（m03329）：图例在、卡片带 data-tier、卡片上写着层级胶囊
    await expect(page.getByRole('group', { name: '按层级过滤' })).toBeVisible();
    const tiers = await page.locator('.react-flow__node [data-tier]').evaluateAll((els) => els.map((el) => el.getAttribute('data-tier')));
    expect(tiers.length).toBeGreaterThan(0);
    for (const tier of tiers) {
      expect(['major-direction', 'minor-direction', 'major-concept', 'minor-concept', 'keyword']).toContain(tier);
    }
    // 关系图谱不画层级胶囊：层级名在图例里，节点靠 data-tier + 圆点颜色区分
    // 页头那段长介绍文字已删（m04513 用户截图要求），把高度让给画布
    await expect(page.getByText('像关系图谱一样看知识')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: '知识树' })).toBeVisible();
    await expect(page.getByRole('button', { name: /大方向/ })).toBeVisible();
    const seenNodeCount = await page.locator('.react-flow__node [data-seen]').count();
    expect(seenNodeCount).toBeGreaterThan(0);

    // 5b) 掌握度筛选五个胶囊已删（m06717 用户：「这五个在图中完全没有具体表现，如果没有用就删掉」）：
    // 掌握度只剩「圆点外环」一种表达，筛选交给「全部/已学/薄弱」（薄弱 = 模糊/混淆），不再单列一排胶囊。
    const lineageChips = await page.getByRole('group', { name: '谱系过滤' }).getByRole('button').allInnerTexts();
    expect(lineageChips).toEqual(['全部', '已学', '薄弱']);
    for (const label of ['理解', '会用', '模糊', '混淆', '未测']) {
      await expect(page.getByRole('button', { name: label, exact: true })).toHaveCount(0);
    }

    // 6) 颜色只表示层级类型、看没看过用线型（m03677）
    const seenFlags = await page.locator('.react-flow__node [data-seen]').evaluateAll((els) => els.map((el) => el.getAttribute('data-seen')));
    expect(seenFlags.length).toBeGreaterThan(0);
    expect(tiers.length).toBeGreaterThanOrEqual(seenFlags.length);
    for (const flag of seenFlags) expect(['true', 'false']).toContain(flag);
    // 图例与统计挪到画布右侧、删掉说明小字与掌握度图例（m05722）
    await expect(page.getByRole('complementary', { name: '图例' })).toBeVisible();
    await expect(page.getByText('看没看过（填充）')).toBeVisible();
    await expect(page.getByText('掌握度（圆点外环）')).toHaveCount(0);
    await expect(page.getByText(/颜色只表示层级类型/)).toHaveCount(0);
    const legendLayout = await page.evaluate(() => {
      const canvas = document.querySelector('.kn-tree-canvas')!.getBoundingClientRect();
      const aside = document.querySelector('aside[aria-label="图例"]')!.getBoundingClientRect();
      const stats = document.querySelector('[data-stats-overlay="true"]')!.getBoundingClientRect();
      return {
        canvasRight: canvas.right, asideLeft: aside.left, asideRight: aside.right, viewport: window.innerWidth,
        stats: { left: stats.left, right: stats.right, top: stats.top, bottom: stats.bottom },
        canvas: { left: canvas.left, right: canvas.right, top: canvas.top, bottom: canvas.bottom },
      };
    });
    expect(legendLayout.asideLeft).toBeGreaterThanOrEqual(legendLayout.canvasRight - 1);
    expect(legendLayout.asideRight).toBeLessThanOrEqual(legendLayout.viewport);
    // 统计浮在画布右下角（m05820），不再占右侧栏
    expect(legendLayout.stats.right).toBeLessThanOrEqual(legendLayout.canvas.right + 1);
    expect(legendLayout.stats.bottom).toBeLessThanOrEqual(legendLayout.canvas.bottom + 1);
    expect(legendLayout.stats.left).toBeGreaterThan(legendLayout.canvas.right - 380);
    expect(legendLayout.stats.top).toBeGreaterThan(legendLayout.canvas.bottom - 160);
    await expect(page.locator('[data-stats-overlay="true"]').getByText(/共 \d+ · 已学/)).toBeVisible();
    await expect(page.getByRole('complementary', { name: '图例' }).getByText('统计')).toHaveCount(0);
    // 标签改用纸色文字光晕压住穿过的连线（m05705 线穿文字 → m05970 底衬色块把线切断、背景露斑）：
    // 不再有不透明底衬，靠 text-shadow 在笔画周围柔化，所以这里断言光晕在、底衬是透明的。
    const labelHalos = await page.locator('.react-flow__node .kn-tree-label').evaluateAll((els) =>
      els.map((el) => ({ halo: getComputedStyle(el).textShadow, bg: getComputedStyle(el).backgroundColor })));
    expect(labelHalos.length).toBeGreaterThan(0);
    for (const item of labelHalos) {
      expect(item.halo).not.toBe('none');
      expect(item.bg).toBe('rgba(0, 0, 0, 0)');
    }
    // 看没看过靠填充表达：没打开过的不再挂眼罩图标（m05540），只有看过的点后面带一个小眼睛（m05288）
    await expect(page.locator('.react-flow__node').getByText('未看', { exact: true })).toHaveCount(0);
    const iconPairs = await page.locator('.react-flow__node [data-seen]').evaluateAll((els) =>
      els.map((el) => [el.getAttribute('data-seen'), el.querySelector('[data-seen-icon]')?.getAttribute('data-seen-icon') ?? null]));
    expect(iconPairs.length).toBeGreaterThan(0);
    for (const [seen, icon] of iconPairs) expect(icon).toBe(seen === 'true' ? 'seen' : null);
    // 关系图谱（m03939）：颜色只表示层级类型，看没看过只改「实心/空心」
    const unseenDots = await page.locator('.react-flow__node [data-seen="false"] [data-dot]').evaluateAll((els) => els.map((el) => getComputedStyle(el).borderTopStyle));
    for (const style of unseenDots) expect(style).toBe('dashed');
    const seenDots = await page.locator('.react-flow__node [data-seen="true"] [data-dot]').evaluateAll((els) => els.map((el) => getComputedStyle(el).borderTopStyle));
    for (const style of seenDots) expect(style).not.toBe('dashed');
    await expect(page.getByText('关系图谱', { exact: true })).toBeVisible();

    // 7) 进页面即居中（m04221）：等 fit 动画结束后，左右/上下留白基本相等，且图谱占到画布的一半以上
    const centering = async () => page.evaluate(() => {
      const flow = document.querySelector('.react-flow') as HTMLElement | null;
      if (flow === null) return null;
      const fr = flow.getBoundingClientRect();
      const rects = Array.from(document.querySelectorAll('.react-flow__node')).map((el) => {
        const r = (el as HTMLElement).getBoundingClientRect();
        return { x: r.x - fr.x, y: r.y - fr.y, w: r.width, h: r.height };
      });
      if (rects.length === 0) return null;
      const x0 = Math.min(...rects.map((r) => r.x)); const y0 = Math.min(...rects.map((r) => r.y));
      const x1 = Math.max(...rects.map((r) => r.x + r.w)); const y1 = Math.max(...rects.map((r) => r.y + r.h));
      return {
        left: x0, right: fr.width - x1, top: y0, bottom: fr.height - y1,
        fillW: (x1 - x0) / fr.width, fillH: (y1 - y0) / fr.height,
      };
    });
    await expect.poll(async () => {
      const c = await centering();
      return c === null ? 999 : Math.max(Math.abs(c.left - c.right), Math.abs(c.top - c.bottom));
    }, { timeout: 5000 }).toBeLessThanOrEqual(8);
    const centered = await centering();
    expect(centered).not.toBeNull();
    expect(Math.max(centered!.fillW, centered!.fillH)).toBeGreaterThan(0.6);
    expect(Math.min(centered!.left, centered!.right)).toBeGreaterThanOrEqual(0);
    expect(Math.min(centered!.top, centered!.bottom)).toBeGreaterThanOrEqual(0);

    // 7) 悬停不能改变取景（m05523 用户「为什么鼠标放上去会自动缩小」）：居中取景不该跟着 hover 重算
    const viewportStyle = async () => (await page.locator('.react-flow__viewport').getAttribute('style')) ?? '';
    const beforeHover = await viewportStyle();
    await page.locator('.react-flow__node').first().hover();
    await page.waitForTimeout(700);
    expect(await viewportStyle()).toBe(beforeHover);
    await page.mouse.move(5, 5);

    // 8) 未看的延伸（m03556）：LLM 给过但没点开的候选 → 右侧虚线节点，点一下就能进内容页
    const pending = page.locator('[data-pending="true"]');
    expect(await pending.count()).toBeGreaterThan(0);
    const pendingLabel = (await pending.first().innerText()).trim();
    expect(pendingLabel.length).toBeGreaterThan(0);
    expect(pendingLabel).not.toContain('未看');
    // 幽灵点本身就是「没看过」，不再额外挂图标（m05540）
    await expect(page.locator('[data-pending="true"] [data-seen-icon]')).toHaveCount(0);
    await pending.first().click();
    await expect(page).toHaveURL(/\/node\//);
    await expect(page.locator('main h1').first()).toContainText(pendingLabel);
  });
});

test.describe('术语详细页（H9 压栈视图）', () => {
  test('直接打开术语页：简介 + 详细正文 + 来源 + 下钻入口', async ({ page }) => {
    await page.goto('/term/学习率');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('学习率');
    await expect(page.getByRole('heading', { name: '来源' })).toBeVisible();
    await expect(page.getByRole('button', { name: '作为关键词下钻' })).toBeVisible();
    await page.getByRole('button', { name: '作为关键词下钻' }).click();
    await expect(page).toHaveURL(/\/node\//);
    await expect(page.locator('main h1').first()).toContainText('学习率');
  });
});

test.describe('设置 / 导出 / 导入（M4）', () => {
  test('学习参数与 mock 开关可用', async ({ page }) => {
    await gotoSettingsTab(page, 'learn');
    await expect(page.getByLabel('每批候选数')).toHaveValue('5');
    await expect(page.getByLabel('方向细分深度上限')).toHaveValue('3');
    // M8.2：置信度算法/Elo 系数/token 预算都折进「高级参数」，展开后才能改
    const advanced = page.locator('details').filter({ hasText: '高级参数' }).first();
    await advanced.locator('summary').click();
    await expect(page.getByLabel('置信度算法')).toHaveValue('elo');
    await page.getByLabel('置信度算法').selectOption('bkt');
    await expect(page.getByLabel('置信度算法')).toHaveValue('bkt');
    await page.getByLabel('置信度算法').selectOption('elo');

    // 主题切换要真的落到 DOM 上（整套配色靠 data-theme 覆盖 token，不写第二套组件样式）
    await page.getByLabel('主题').selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.getByLabel('主题').selectOption('light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    // U10：先给「先用示例试试」这一项决定；真实连接字段和高级设置默认收起
    await gotoSettingsTab(page, 'model');
    const sampleSwitch = page.getByRole('switch', { name: '先用示例试试' });
    await expect(sampleSwitch).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByLabel('API Key', { exact: true })).toHaveCount(0);
    const modelAdvanced = page.locator('details').filter({ hasText: '高级设置：测试连接' }).first();
    await expect(modelAdvanced.getByLabel('显示悬浮球')).toBeHidden();
    await sampleSwitch.click();
    await expect(sampleSwitch).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByLabel('API Key', { exact: true })).toBeVisible();
    await expect(modelAdvanced.getByLabel('显示悬浮球')).toBeHidden();
  });

  test('厂商预设：openai 预填端点/模型，custom 保留当前值并可手改（刷新后恢复）', async ({ page }) => {
    await page.goto('/settings');
    const sampleSwitch = page.getByRole('switch', { name: '先用示例试试' });
    await expect(sampleSwitch).toHaveAttribute('aria-checked', 'true');
    await sampleSwitch.click();
    await expect(sampleSwitch).toHaveAttribute('aria-checked', 'false');
    const provider = page.getByLabel('厂商预设（OpenAI 兼容）');
    await expect(provider).toHaveValue('deepseek');
    // 关掉示例（不发起任何调用）后，预设可选并预填，输入框也可预填/手改
    await provider.selectOption('openai');
    await expect(page.getByLabel('Base URL', { exact: true })).toHaveValue('https://api.openai.com/v1');
    await expect(page.getByLabel('Model', { exact: true })).toHaveValue('gpt-4o-mini');

    // custom：不预填，保留当前值
    await provider.selectOption('custom');
    await expect(provider).toHaveValue('custom');
    await expect(page.getByLabel('Base URL', { exact: true })).toHaveValue('https://api.openai.com/v1');
    await expect(page.getByLabel('Model', { exact: true })).toHaveValue('gpt-4o-mini');

    // 自定义厂商在 mock 下也能直接手改端点/模型（2026-12-08 用户反馈「自定义模型没法改」）；只改设置，不触发真实调用
    await expect(page.getByLabel('Base URL', { exact: true })).toBeEnabled();
    await expect(page.getByLabel('Model', { exact: true })).toBeEnabled();
    await page.getByLabel('Base URL', { exact: true }).fill('https://my-gateway.example.com/v1');
    await page.getByLabel('Model', { exact: true }).fill('my-custom-model');
    await expect(page.getByLabel('Base URL', { exact: true })).toHaveValue('https://my-gateway.example.com/v1');
    await expect(sampleSwitch).toHaveAttribute('aria-checked', 'false');

    // provider 与手改端点经 localStorage 镜像 / Dexie 恢复，刷新后仍在
    await page.reload();
    await expect(page.getByRole('switch', { name: '先用示例试试' })).toHaveAttribute('aria-checked', 'false');
    await expect(provider).toHaveValue('custom');
    await expect(page.getByLabel('Base URL', { exact: true })).toHaveValue('https://my-gateway.example.com/v1');
    await expect(page.getByLabel('Model', { exact: true })).toHaveValue('my-custom-model');
  });

  test('千问 Token Plan 预设预填套餐端点与旗舰模型', async ({ page }) => {
    await page.goto('/settings');
    await page.getByRole('switch', { name: '先用示例试试' }).click();
    await page.getByLabel('厂商预设（OpenAI 兼容）').selectOption('qwen-token-plan');
    await expect(page.getByLabel('Base URL', { exact: true })).toHaveValue('https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1');
    await expect(page.getByLabel('Model', { exact: true })).toHaveValue('qwen4-max');
  });

  test('测试连接后刷出可访问模型列表（mock 确定性），点胶囊即改 Model', async ({ page }) => {
    await page.goto('/settings');
    const advanced = page.locator('details').filter({ hasText: '高级设置：测试连接' }).first();
    await expect(advanced.getByRole('button', { name: '测试连接' })).toBeHidden();
    await advanced.locator('summary').click();
    await page.getByRole('button', { name: '测试连接' }).click();
    const list = page.getByRole('listbox', { name: '可访问模型列表' });
    await expect(list).toBeVisible();
    const options = list.getByRole('option');
    await expect(options).toHaveCount(3);
    const target = options.nth(1);
    const id = ((await target.textContent()) ?? '').trim();
    await target.click();
    await expect(target).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText(/示例模式：不用真实连接。/)).toBeVisible();
    await page.getByRole('switch', { name: '先用示例试试' }).click();
    await expect(page.getByLabel('Model', { exact: true })).toHaveValue(id);
    // 换厂商后旧列表立即失效
    await page.getByLabel('厂商预设（OpenAI 兼容）').selectOption('openai');
    await expect(list).toHaveCount(0);
  });
  test('导出得到校验过的 JSON（文件名规范、只含学习数据：无设置无 apiKey），再导入可合并', async ({ page }) => {
    // 本机 headless 环境下 chromium 会把任何 blob 下载标成 canceled（合成下载也一样），
    // saveAs 因此不可用；这里仍走真实的「点导出 → <a download>」链路，只是把 Blob 文本读出来自己落盘。
    await page.addInitScript(() => {
      const w = window as unknown as { __exportBlobText?: string | null };
      w.__exportBlobText = null;
      const createObjectURL = URL.createObjectURL.bind(URL);
      URL.createObjectURL = ((obj: Blob | MediaSource) => {
        if (typeof Blob !== 'undefined' && obj instanceof Blob) {
          void obj.text().then((text) => {
            w.__exportBlobText = text;
          });
        }
        return createObjectURL(obj);
      }) as typeof URL.createObjectURL;
    });

    await gotoSettingsTab(page, 'data');
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: '导出', exact: true }).click(),
    ]);
    const name = download.suggestedFilename();
    expect(name).toMatch(/^knowledge-nav-\d{8}-\d{4}\.json$/);

    await expect
      .poll(async () => page.evaluate(() => (window as unknown as { __exportBlobText?: string | null }).__exportBlobText), { timeout: 10000 })
      .not.toBeNull();
    const raw = await page.evaluate(() => (window as unknown as { __exportBlobText?: string | null }).__exportBlobText ?? '');
    expect(raw.includes('"apiKey"')).toBe(false);
    // m10449：导出只装学习数据，设置（模型/主题/参数）一律不进文件
    expect(raw.includes('"settings"')).toBe(false);
    expect(raw.includes('"selfReports"')).toBe(true);
    const bundle = JSON.parse(raw) as { checksum?: string; schemaVersion?: number; nodes?: unknown[] };
    expect(bundle.schemaVersion).toBe(1);
    expect(String(bundle.checksum)).toHaveLength(64);

    const { writeFileSync } = await import('node:fs');
    const filePath = test.info().outputPath(name);
    writeFileSync(filePath, raw, 'utf8');

    await page.getByLabel('选择导入文件').setInputFiles(filePath);
    await expect(page.getByRole('dialog', { name: '导入确认' })).toBeVisible();
    await expect(page.getByText(/校验通过（schema \/ 版本 \/ checksum）/)).toBeVisible();
    await page.getByRole('button', { name: '合并导入' }).click();
    await expect(page.getByText(/已合并：新增/)).toBeVisible();
  });

  test('默认保存位置可查看/更改，生成内容可导出到该位置（m03170）', async ({ page }) => {
    await gotoSettingsTab(page, 'data');
    await expect(page.getByText('默认保存位置')).toBeVisible();
    await expect(page.getByText('浏览器下载目录').first()).toBeVisible();

    // Chromium 支持 File System Access → 给「选择文件夹…」；不支持则必须给出说明，不能是死按钮
    const chooseFolder = page.getByRole('button', { name: '选择文件夹…' });
    const unsupported = page.getByText(/不支持选文件夹/);
    expect((await chooseFolder.count()) + (await unsupported.count())).toBeGreaterThan(0);

    // 未设默认文件夹时，导出生成内容仍走浏览器下载（降级路径不能坏）
    await gotoSettingsTab(page, 'cost');
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: '导出生成内容' }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^knowledge-nav-生成内容-\d{8}-\d{4}\.json$/);
    await expect(page.getByText(/已下载 knowledge-nav-生成内容-/)).toBeVisible();
    // 回执里要说清楚内容构成（节点正文 / 缓存条数）
    await expect(page.getByText(/个节点正文 · \d+ 条缓存/)).toBeVisible();
  });

  test('清空工作副本需两次确认', async ({ page }) => {
    await gotoSettingsTab(page, 'data');
    await page.getByRole('button', { name: '清空工作副本' }).click();
    await expect(page.getByRole('dialog', { name: '清空工作副本？' })).toBeVisible();
    await expect(page.getByText('清空工作副本？')).toBeVisible();
    await page.getByRole('button', { name: '取消' }).click();
    await expect(page.getByRole('dialog', { name: '清空工作副本？' })).toBeHidden();
  });
});


test.describe('正文标记导航（H8 / H10）', () => {
  test('H8：内联术语 → 悬浮窗看简介不压栈（URL 不变），「在新页打开」才压栈进 /term（H9）', async ({ page }) => {
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await answerUntilReport(page);
    await page.getByRole('button', { name: '进入' }).first().click();
    await expect(page.locator('main h1').first()).toContainText('计算机');
    await expect(page.getByText('继续探索')).toBeVisible();
    const nodeUrl = page.url();

    await page.locator('main').getByRole('button', { name: /相关术语：算法/ }).click();
    // m11613 图三：点开的术语统一成悬浮窗（简介/详解两个 tab），不是居中模态
    const win = page.getByRole('dialog', { name: '术语：算法' });
    await expect(win).toBeVisible();
    await expect(win.getByRole('tab', { name: '简介' })).toHaveAttribute('aria-selected', 'true');
    await expect(page).toHaveURL(nodeUrl); // H8：悬浮窗不压栈、URL 不变

    await page.keyboard.press('Escape');
    await expect(win).toBeHidden();
    await expect(page).toHaveURL(nodeUrl);

    await page.locator('main').getByRole('button', { name: /相关术语：算法/ }).click();
    // 切到「详解」才请求 T8（懒加载），然后「在新页打开」= 原「详细」压栈能力（H9）
    await win.getByRole('tab', { name: '详解' }).click();
    await expect(win.getByRole('tab', { name: '详解' })).toHaveAttribute('aria-selected', 'true');
    await expect(win.getByText(/术语 · 详解 · T8/)).toBeVisible();
    await win.getByRole('button', { name: '在新页打开' }).click();
    await expect(page).toHaveURL(/\/term\//); // H9：详细页压栈
    await expect(page.locator('main h1').first()).toContainText('算法');
  });

  test('悬浮窗可缩放：拖右下角 / 方向键，尺寸记住，下缘无投影（m12289 / m12312）', async ({ page }) => {
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await answerUntilReport(page);
    await page.getByRole('button', { name: '进入' }).first().click();
    await page.locator('main').getByRole('button', { name: /相关术语：算法/ }).click();
    const win = page.getByRole('dialog', { name: '术语：算法' });
    await expect(win).toBeVisible();
    // m12312：两个悬浮窗下缘的硬投影去掉
    await expect(win).toHaveCSS('box-shadow', 'none');
    const before = await win.boundingBox();
    expect(before).not.toBeNull();
    const handle = win.getByRole('separator', { name: '调整窗口大小' });
    await expect(handle).toBeVisible();
    const hb = await handle.boundingBox();
    expect(hb).not.toBeNull();
    const cx = hb!.x + hb!.width / 2;
    const cy = hb!.y + hb!.height / 2;
    // 拖右下角放大
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 140, cy + 90, { steps: 6 });
    await page.mouse.up();
    const grown = await win.boundingBox();
    expect(grown!.width).toBeGreaterThan(before!.width + 100);
    expect(grown!.height).toBeGreaterThan(before!.height + 60);
    // 键盘也能调：把手聚焦后按方向键缩小
    await handle.focus();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowUp');
    const shrunk = await win.boundingBox();
    expect(shrunk!.width).toBeLessThan(grown!.width);
    // 尺寸记住了（按窗种类存 detail），下次开窗沿用
    const stored = await page.evaluate(() => localStorage.getItem('kn:float-size:detail'));
    expect(stored).toContain('width');
  });

  test('H9+：术语里再进一个术语，回退按钮显示「返回上一个术语」并回到上一个术语（m04513）', async ({ page }) => {
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await answerUntilReport(page);
    await page.getByRole('button', { name: '进入' }).first().click();
    await page.locator('main').getByRole('button', { name: /相关术语：算法/ }).click();
    await page.getByRole('dialog', { name: '术语：算法' }).getByRole('button', { name: '在新页打开' }).click();
    await expect(page).toHaveURL(/\/term\//);
    await expect(page.locator('main h1').first()).toContainText('算法');
    // 第一站（从节点进来）：按钮仍是「回退到来源」
    await expect(page.getByRole('button', { name: '回退到来源' })).toBeVisible();

    // 术语页右栏「正文里的相关术语」→ 再进一个术语
    const relatedChips = page.locator('aside button').filter({ hasNotText: '作为关键词下钻' });
    test.skip((await relatedChips.count()) === 0, 'mock 正文没有标记其它术语');
    const nextTerm = (await relatedChips.first().innerText()).trim();
    // M7.2 / m11613：点术语先出悬浮窗简介（不压栈），「在新页打开」才进新术语页
    await relatedChips.first().click();
    const brief = page.getByRole('dialog', { name: '术语：' + nextTerm });
    await expect(brief).toBeVisible();
    await expect(page.locator('main h1').first()).toContainText('算法');
    await brief.getByRole('button', { name: '在新页打开' }).click();
    await expect(page.locator('main h1').first()).toContainText(nextTerm);
    // 第二站：按钮改成「返回上一个术语：<上一站>」，并且真的能回到上一个术语
    await expect(page.getByRole('button', { name: '返回上一个术语：算法' })).toBeVisible();
    await page.getByRole('button', { name: '返回上一个术语：算法' }).click();
    await expect(page.locator('main h1').first()).toContainText('算法');
    await expect(page).toHaveURL(/\/term\//);
  });

  test('H10：内联关键词 → 新建/复用节点并压栈下钻，回退回原节点', async ({ page }) => {
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await answerUntilReport(page);
    await page.getByRole('button', { name: '进入' }).first().click();
    await expect(page.locator('main h1').first()).toContainText('计算机');
    await expect(page.getByText('继续探索')).toBeVisible();

    await page.locator('main').getByRole('button', { name: '数据库', exact: true }).click();
    await expect(page).toHaveURL(/\/node\//);
    await expect(page.locator('main h1').first()).toContainText('数据库');
    await expect(page.getByRole('button', { name: '回退' })).toBeVisible();
    await page.getByRole('button', { name: '回退' }).click();
    await expect(page.locator('main h1').first()).toContainText('计算机');
  });
});

test.describe('知识树手动合并（§6.6）', () => {
  test('合并模式：先点重复节点再点目标 → 确认 → 节点数减少、边/证据重映射', async ({ page }) => {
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
    // 只数「真实概念节点」：pending 幽灵点也带 data-tier（m06477），但它们是候选投影，
    // 合并会连带改变它们的条数（子节点自己的候选批被并进父批），不能用来核对节点数。
    const conceptNodes = page.locator('.react-flow__node [data-tier]:not([data-pending])');
    const before = await conceptNodes.count();
    expect(before).toBeGreaterThanOrEqual(2);

    const flowNode = (label: string) => page.locator('.react-flow__node').filter({ has: page.getByText(label, { exact: true }) });
    await page.getByRole('button', { name: '合并重复节点' }).click();
    await expect(page.getByText('合并模式：')).toBeVisible();
    await flowNode(childLabel).first().click();
    await flowNode('计算机').first().click();
    await expect(page.getByRole('dialog', { name: '合并重复节点' })).toBeVisible();
    await page.getByRole('button', { name: '确认合并' }).click();
    await expect(page.getByText(/已把「/)).toBeVisible();
    await expect(conceptNodes).toHaveCount(before - 1);
  });
});

test.describe('测量体验（m01747 / m01751）', () => {
  test('不会记欠缺证据、跳过不记分', async ({ page }) => {
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await page.getByRole('button', { name: '不会', exact: true }).click();
    await expect(page.getByText('标记不会').first()).toBeVisible();
    await expect(page.getByText('已答').first()).toContainText('1');
    await page.getByRole('button', { name: '下一题' }).click();
    await page.getByRole('button', { name: '跳过', exact: true }).click();
    await expect(page.getByText('已答').first()).toContainText('1');
  });

  test('中途离开再回来：续测保留已答进度', async ({ page }) => {
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await page.locator('main div.grid button').first().click();
    await expect(page.getByText('已答').first()).toContainText('1');
    await page.getByRole('link', { name: '知识树' }).click();
    await expect(page).toHaveURL(/\/tree$/);
    await page.waitForTimeout(400); // 等 write-through 的 IDB 事务提交，再整页跳
    await page.goto('/quiz?direction=' + encodeURIComponent('计算机') + '&entry=direct');
    await expect(page.getByText('继续上次测量').first()).toBeVisible();
    // 续测状态从本机工作副本恢复：给恢复 + 重渲染一点时间（整页跳转后是异步 hydrate）
    await expect
      .poll(async () => (await page.getByText('已答').first().innerText()).replace(/\s+/g, ' '), { timeout: 10000 })
      .toContain('已答 1');
  });

  test('报告含错点分析与知识画像，欠缺概念在学习页挂标识', async ({ page }) => {
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    // 作答顺序保持「先两题选项、最后一题『不会』」——这个顺序决定 mock 的难度轨迹，
    // 先点『不会』会让引擎在第 2 题就触发停止、报告不足 3 题（2026-12-08 实测）。
    // 每一步都等状态（选项可点 / 反馈出现）再动作，避免撞渲染空档。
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
    await expect(page.getByRole('heading', { name: '错点分析' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '知识画像' })).toBeVisible();
    await page.getByRole('button', { name: '进入', exact: true }).first().click();
    await expect(page.getByText(/自测错点/).first()).toBeVisible();
  });
});

test.describe('成本与错题本（m01858）', () => {
  test('token 消耗跨刷新保留，不随网页刷新清零', async ({ page }) => {
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await page.locator('main div.grid button').first().click();
    const parse = (text: string | null): number => {
      const raw = (text ?? '').replace(/[^0-9.]/g, '');
      const value = Number(raw);
      if (!Number.isFinite(value)) return 0;
      return (text ?? '').includes('K') ? Math.round(value * 1000) : Math.round(value);
    };
    // m11613 图二：顶栏不再放 token/缓存，累计值只在设置 → 成本卡
    const readTokens = async (): Promise<number> => {
      await gotoSettingsTab(page, 'cost');
      return parse(await page.getByText('token 累计').locator('..').locator('p').first().textContent());
    };
    const before = await readTokens();
    expect(before).toBeGreaterThan(0);
    // U10：成本先按学习者要做的事分组，每行是具体动作；T 编号只在悬停提示里备查
    const costTable = page.locator('table').first();
    await expect(costTable.getByRole('columnheader', { name: /测量 · 摸清我会什么/ })).toBeVisible();
    await expect(costTable).toContainText('出下一道测量题');
    await expect(costTable).not.toContainText('T3');
    await expect(costTable).not.toContainText('方向分解');
    // 等 write-through 真落进 IndexedDB 再刷新（固定 400ms 在负载高时会假失败，m06717）
    await expect
      .poll(
        async () =>
          page.evaluate(async () => {
            const request = indexedDB.open('knowledge-nav');
            const db = (await new Promise((resolve, reject) => {
              request.onsuccess = () => resolve(request.result);
              request.onerror = () => reject(request.error);
            })) as IDBDatabase;
            const store = db.transaction('quizSessions', 'readonly').objectStore('quizSessions');
            const sessions = (await new Promise((resolve) => {
              const q = store.getAll();
              q.onsuccess = () => resolve(q.result);
            })) as { items?: { result?: unknown }[]; runtime?: unknown }[];
            db.close();
            // 除「已答条目」外还要等续测快照 runtime 落盘：只等 items 时刷新可能拿不到续测状态，
            // 页面会另起一个 0 题会话（m06717 遗留偶发，2026-12-09 复现）。
            return Math.max(
              0,
              ...sessions
                .filter((s) => s.runtime !== undefined)
                .map((s) => (s.items ?? []).filter((i) => i.result !== undefined).length),
            );
          }),
        { timeout: 5000 },
      )
      .toBeGreaterThan(0);
    await page.reload();
    // 「已答 1」的续测快照恢复由测量持久化用例覆盖；这里只验成本累计不倒退
    const after = await readTokens();
    // 刷新后累计值不清零；续测可能再发一次 T3，所以只要求不倒退
    expect(after).toBeGreaterThanOrEqual(before);
  });

  test('错题本：出过的题存本机，可免费重练', async ({ page }) => {
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await page.getByRole('button', { name: '不会', exact: true }).click();
    await page.goto('/mistakes');
    await expect(page.getByRole('heading', { name: '错题本' })).toBeVisible();
    await expect(page.getByText('错题 1').first()).toBeVisible();
    const card = page.locator('main .kn-stagger > div').first();
    await card.locator('div.grid button').first().click();
    await expect(card.getByText(/重练答对|重练仍错/)).toBeVisible();
    await expect(card.getByText('解析').first()).toBeVisible();
  });
});

test.describe('可点性（m01966）', () => {
  test('顶栏徽章都可点：等级弹进度卡、金币进设置、模型徽章进设置', async ({ page }) => {
    await page.goto('/entry');
    await page.getByRole('button', { name: /Lv\.\d/ }).click();
    const dialog = page.getByRole('dialog', { name: '学者等级进度' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/已点亮 \d+ 个概念/)).toBeVisible();
    await expect(dialog.getByRole('button', { name: /去知识树/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // m11613 图二：顶栏不再放 token/缓存消耗（只在设置 → 成本）
    await expect(page.locator('header')).not.toContainText(/tokens/);
    await page.goto('/entry');
    await page.locator('header').getByRole('link', { name: /mock 模式|真模型/ }).click();
    await expect(page).toHaveURL(/\/settings$/);
  });
});

test.describe('正文列表排版（m02376 错位回归）', () => {
  test('列表项开头加粗标签保持单行，不被压成 1 字宽竖排', async ({ page }) => {
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await answerUntilReport(page);
    await page.getByRole('button', { name: '进入' }).first().click();
    await expect(page).toHaveURL(/\/node\//);
    // mock T6 正文里有「- **定义与边界**：…」这种加粗标签行（真实模型最常见写法）
    const strong = page.locator('article .kn-li strong').first();
    await expect(strong).toBeVisible();
    const labels = await page.locator('article .kn-li strong').evaluateAll((els) =>
      els.map((el) => {
        const rect = el.getBoundingClientRect();
        return { text: (el.textContent ?? '').trim(), width: Math.round(rect.width), height: Math.round(rect.height) };
      }),
    );
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      // 竖排时高度会到 40+、宽度只剩 1 个字（约 15px）；单行时高度 ≈ 行高 28
      expect(label.height, label.text + ' 被压成竖排').toBeLessThan(36);
      expect(label.width, label.text + ' 宽度过窄').toBeGreaterThan(30);
    }
    // 列表标记（圆点/编号）与正文之间的分隔仍在：每个 li 的第一个子元素都是流容器
    const allWrapped = await page.locator('article .kn-li').evaluateAll((els) =>
      els.every((el) => el.firstElementChild?.tagName === 'DIV'),
    );
    expect(allWrapped).toBe(true);
  });
});

test.describe('学科分图与重叠（m04332）', () => {
  /** 直接往 IndexedDB 写两门学科 + 三个跨学科重叠知识点（不走 UI，省掉两遍测量）。 */
  async function seedSubjects(page: Page): Promise<void> {
    await page.goto('/entry');
    await page.evaluate(async () => {
      const prov = { model: 'seed', promptVersion: 'seed', generatedAt: Date.now() };
      const mk = (id: string, label: string, kind: string, granularity: number, parentIds: string[]) => ({
        id, canonicalKey: label, label, aliases: [], kind, granularity, parentIds, provenance: prov,
      });
      const rows = [
        mk('s-cs', '计算机', 'direction', 0, []),
        mk('s-ml', '机器学习', 'keyword', 1, ['s-cs']),
        mk('s-dl', '深度学习', 'keyword', 2, ['s-ml']),
        mk('s-transformer', 'Transformer', 'keyword', 3, ['s-dl']),
        mk('s-math', '数学', 'direction', 0, []),
        mk('s-linear', '线性代数', 'keyword', 2, ['s-math', 's-ml']),
        mk('s-calc', '微积分', 'keyword', 2, ['s-math']),
        mk('s-optimize', '最优化', 'keyword', 2, ['s-math', 's-dl']),
      ];
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('knowledge-nav');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('nodes', 'readwrite');
        for (const row of rows) tx.objectStore('nodes').put(row);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    });
  }

  test('两门学科分开成图，重叠知识点在两个视图里都能看到并互相提示', async ({ page }) => {
    await seedSubjects(page);
    await page.goto('/tree');
    const subjects = page.getByRole('group', { name: '按学科分图' });
    await expect(subjects).toBeVisible();
    await expect(subjects.getByRole('button', { name: /^计算机/ })).toBeVisible();
    await expect(subjects.getByRole('button', { name: /^数学/ })).toBeVisible();

    // 全部学科：重叠点挂「跨学科」，两棵学科树同时在
    await expect(page.locator('.react-flow__node', { hasText: '线性代数' })).toContainText('跨学科');
    await expect(page.locator('.react-flow__node', { hasText: 'Transformer' })).toBeVisible();

    // 只选数学：计算机独有的节点消失，重叠点改成「也属计算机」
    await subjects.getByRole('button', { name: /^数学/ }).click();
    await expect(page.locator('.react-flow__node', { hasText: '线性代数' })).toContainText('也属计算机');
    await expect(page.locator('.react-flow__node', { hasText: 'Transformer' })).toHaveCount(0);

    // 打开重叠知识点：内容页也告诉用户它和另一门学科重叠
    await page.locator('.react-flow__node', { hasText: '线性代数' }).click();
    await expect(page).toHaveURL(/\/node\//);
    // U11：元数据与审计状态默认折叠，展开后全部仍在。
    const nodeDetails = page.locator('details').filter({ hasText: '更多状态与学习记录' }).first();
    await expect(nodeDetails).toBeVisible();
    await nodeDetails.locator('summary').click();
    await expect(page.getByText('学科 计算机 · 数学')).toBeVisible();
    await expect(page.getByText('跨学科重叠')).toBeVisible();
  });
});

test.describe('术语库：术语从知识树移出、按学科归类（m05020）', () => {
  test('知识树缩小时藏标签；术语不再进树，改到 /terms 按学科分组，点开进术语页', async ({ page }) => {
    await page.goto('/entry');
    await page.evaluate(async () => {
      const prov = { model: 'seed', promptVersion: 'seed', generatedAt: Date.now() };
      const cs = {
        id: 'seed-cs',
        canonicalKey: '计算机',
        label: '计算机',
        aliases: [],
        kind: 'direction',
        granularity: 0,
        parentIds: [],
        provenance: prov,
      };
      const ai = {
        id: 'seed-ai',
        canonicalKey: '人工智能',
        label: '人工智能',
        aliases: [],
        kind: 'keyword',
        granularity: 1,
        parentIds: ['seed-cs'],
        provenance: prov,
      };
      const rl = {
        id: 'seed-rl',
        canonicalKey: '强化学习',
        label: '强化学习',
        aliases: [],
        kind: 'keyword',
        granularity: 2,
        parentIds: ['seed-ai', 'seed-cs'],
        provenance: prov,
        content: {
          markdown: '**关键机制**：[[term:mdp|马尔可夫决策过程]] 用状态、动作与奖励描述问题。',
          sources: [],
          confidence: 'medium',
          cachedAt: Date.now(),
          example: { kind: 'case', title: '下棋时的取舍', body: '每一步都在状态里选动作，赢了就是奖励。', v: 2 },
        },
      };
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('knowledge-nav');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('nodes', 'readwrite');
        tx.objectStore('nodes').put(cs);
        tx.objectStore('nodes').put(ai);
        tx.objectStore('nodes').put(rl);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    });

    // 知识树：术语不再出现在树里；缩小时标签隐藏（data-labels 开关）
    await page.goto('/tree');
    await expect(page.locator('.react-flow__node', { hasText: '强化学习' })).toBeVisible();
    await expect(page.locator('.react-flow__node [data-term="true"]')).toHaveCount(0);

    // 关系线：默认只画主干；悬停某点才展开它的交叉引用（m05256「线又乱又连不对」）
    await expect.poll(async () => await page.locator('.kn-edge-parent').count(), { timeout: 15000 }).toBeGreaterThan(0);
    await expect(page.locator('.kn-edge-related')).toHaveCount(0);
    const rlNode = page.locator('.react-flow__node', { hasText: '强化学习' }).first();
    // 悬停判定要抗「取景动画还没走完」：入页后 60ms/420ms 两次 setCenter 会把节点从鼠标下移走，
    // 那一刻 hover 被 onNodeMouseLeave 清掉、related 边一直是 0（整套 e2e 里偶发失败过）。
    // 所以 poll 里每次都重新 hover 一次，取景稳定后自然能读到 1 条 related 边。
    await expect.poll(async () => {
      await rlNode.hover();
      return await page.locator('.kn-edge-related').count();
    }, { timeout: 10000 }).toBe(1);
    await page.mouse.move(5, 5);
    await expect.poll(async () => await page.locator('.kn-edge-related').count(), { timeout: 5000 }).toBe(0);

    // 主干线的两端必须落在圆点中心（m05589 用户「线还是歪的，没有连到对的位置上」）：
    // 量每条 parent 边的起点/终点到最近圆点的屏幕距离，误差应在一两个像素内。
    const edgeGap = await page.evaluate(() => {
      const dots = Array.from(document.querySelectorAll('.react-flow__node [data-dot]')).map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      if (dots.length === 0) return 999;
      let worst = 0;
      const paths = Array.from(document.querySelectorAll<SVGPathElement>('.react-flow__edge.kn-edge-parent path.react-flow__edge-path'));
      for (const path of paths) {
        const matrix = path.getScreenCTM();
        if (matrix === null) continue;
        const length = path.getTotalLength();
        for (const at of [0.5, length - 0.5]) {
          const point = path.getPointAtLength(at);
          const screen = new DOMPoint(point.x, point.y, 0, 1).matrixTransform(matrix);
          const nearest = Math.min(...dots.map((dot) => Math.hypot(dot.x - screen.x, dot.y - screen.y)));
          worst = Math.max(worst, nearest);
        }
      }
      return worst;
    });
    expect(edgeGap).toBeLessThan(3);

    // 标签不再垫不透明底衬（m05970 用户：「这个线怎么是断的，背景问题吧」→ 改成文字光晕）：
    // 底衬原来用 flex-1 拉满整个节点盒，而幽灵点/概念盒比文字宽一截，
    // 线从文字右侧的空白处被这块色块切掉，看上去就是断线；色块还盖住了画布点阵。
    // 现在标签盒必须只包住文字（不能比文字宽出 14px 以上），否则又会切出空白把线截断。
    const labelSlack = await page.evaluate(() => {
      const labels = Array.from(document.querySelectorAll<HTMLElement>('.kn-tree-label'));
      let worst = 0;
      for (const label of labels) {
        const range = document.createRange();
        range.selectNodeContents(label);
        const textWidth = range.getBoundingClientRect().width;
        if (textWidth === 0) continue;
        worst = Math.max(worst, label.getBoundingClientRect().width - textWidth);
      }
      return worst;
    });
    expect(labelSlack).toBeLessThan(14);

    const canvas = page.locator('.kn-tree-canvas');
    await expect(canvas).toHaveAttribute('data-labels', 'on');
    const box = await canvas.boundingBox();
    if (box !== null) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, 1200);
      await page.mouse.wheel(0, 1200);
    }
    await expect.poll(async () => await canvas.getAttribute('data-labels'), { timeout: 5000 }).toBe('off');
    // 鼠标还停在画布中心时可能正好悬停在某个节点上，hover 会把它的名字/刻度恢复成 1——
    // 先移出画布（触发 onNodeMouseLeave 清掉 hoverId），再断言「全都藏起来了」。
    await page.mouse.move(5, 5);

    // 难度刻度跟名字一起按缩放隐藏（m06609 用户：「这个难度也应该…跟节点一样的缩小时忽略，
    // 放大之后跟节点名称一样一块显示」）。延伸点曾用 Tailwind opacity-70 弱化，utilities 层
    // 晚于 components 层，0.7 盖掉了隐藏规则的 opacity: 0 → 缩小时名字没了、刻度还亮着。
    const meterOpacity = async () =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>('.kn-tree-canvas .kn-tree-diff')).map((el) =>
          Number(getComputedStyle(el).opacity),
        ),
      );
    // poll 里每轮都把鼠标再移出一次：树在负载高时会晚一拍重渲染，:hover 恢复可能在下一次 mousemove 前残留
    await expect
      .poll(
        async () => {
          await page.mouse.move(5, 5);
          return (await meterOpacity()).every((value) => value === 0);
        },
        { timeout: 10000 },
      )
      .toBe(true);
    await expect
      .poll(
        async () => {
          await page.mouse.move(5, 5);
          return page.evaluate(() =>
            Array.from(document.querySelectorAll<HTMLElement>('.kn-tree-canvas .kn-tree-label')).every(
              (el) => Number(getComputedStyle(el).opacity) === 0,
            ),
          );
        },
        { timeout: 10000 },
      )
      .toBe(true);

    // 放大回标签阈值以上：刻度跟名字一块回来
    if (box !== null) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -1200);
      await page.mouse.wheel(0, -1200);
    }
    await expect.poll(async () => await canvas.getAttribute('data-labels'), { timeout: 5000 }).toBe('on');
    await expect
      .poll(async () => (await meterOpacity()).every((value) => value > 0), { timeout: 5000 })
      .toBe(true);

    // 导航里有「术语库」，打开后按学科分组
    await page.getByRole('link', { name: '术语库' }).click();
    await expect(page).toHaveURL(/\/terms$/);
    await expect(page.getByRole('heading', { name: '术语库' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '计算机' })).toBeVisible();
    const termButton = page.getByRole('button', { name: /马尔可夫决策过程/ });
    await expect(termButton).toBeVisible();

    // 点术语 → 术语详细页（H9 压栈），回退回到术语库
    await termButton.click();
    await expect(page).toHaveURL(/\/term\//);
    await expect(page.locator('main h1').first()).toContainText('马尔可夫决策过程');
  });
});

test.describe('自动术语：没打标记的专业词也能点开解释（m04749）', () => {
  test('正文里的「马尔可夫决策过程（MDP）」会变成可点的术语，点开有简介', async ({ page }) => {
    await page.goto('/entry');
    await page.evaluate(async () => {
      const prov = { model: 'seed', promptVersion: 'seed', generatedAt: Date.now() };
      const row = {
        id: 'auto-term-node',
        canonicalKey: '强化学习',
        label: '强化学习',
        aliases: [],
        kind: 'keyword',
        granularity: 2,
        parentIds: [],
        provenance: prov,
        content: {
          markdown:
            '**关键机制**：核心框架是马尔可夫决策过程（MDP）——状态、动作与奖励。\n\n## 例子\n\n模型自己又写了一段例子：下棋时每一步都在状态里选动作。\n\n- 另一个缩写 LLM 也值得点开看看。',
          sources: [],
          confidence: 'medium',
          cachedAt: Date.now(),
          // 现行 T6 契约要求每个知识点带例子（m07570）；缺了会被当作过期内容重生成
          example: { kind: 'case', title: '下棋时的取舍', body: '每一步都在状态里选动作，赢了就是奖励。', v: 2 },
        },
      };
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('knowledge-nav');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('nodes', 'readwrite');
        tx.objectStore('nodes').put(row);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    });

    await page.goto('/node/auto-term-node');
    // 正文里的「## 例子」整节被切掉，页面上只保留独立的结构化例子卡（2026-12-09 用户反馈「例子重合」）
    await expect(page.locator('main').getByRole('heading', { name: '例子' })).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText('模型自己又写了一段例子');
    await expect(page.locator('[data-example]')).toHaveCount(1);

    const autoTerm = page.locator('main').getByRole('button', { name: '马尔可夫决策过程' });
    await expect(autoTerm).toBeVisible();
    await autoTerm.click();
    await expect(page.getByRole('dialog', { name: '术语：马尔可夫决策过程' })).toBeVisible();
    // 点完不压栈：URL 仍是节点页（H8）
    await expect(page).toHaveURL(/\/node\/auto-term-node/);
  });
});

test.describe('难度：知识树按难易排序 + 学习时标注（m06170）', () => {
  test('节点上有难度刻度；切「由易到难」按难度分带；节点页/术语库显示难度', async ({ page }) => {
    await page.goto('/entry');
    await page.evaluate(async () => {
      const prov = { model: 'seed', promptVersion: 'seed', generatedAt: Date.now() };
      const base = { aliases: [], provenance: prov };
      const nodes = [
        { ...base, id: 'diff-cs', canonicalKey: '计算机', label: '计算机', kind: 'direction', granularity: 0, parentIds: [] },
        { ...base, id: 'diff-ai', canonicalKey: '人工智能', label: '人工智能', kind: 'keyword', granularity: 1, parentIds: ['diff-cs'], difficulty: 2 },
        {
          ...base, id: 'diff-rl', canonicalKey: '强化学习', label: '强化学习', kind: 'keyword', granularity: 2, parentIds: ['diff-ai'], difficulty: 4,
          content: {
            markdown: '**关键机制**：[[term:mdp|马尔可夫决策过程]] 用状态、动作与奖励描述问题。',
            sources: [], confidence: 'medium', cachedAt: Date.now(),
            example: { kind: 'case', title: '下棋时的取舍', body: '每一步都在状态里选动作，赢了就是奖励。', v: 2 },
          },
        },
        { ...base, id: 'diff-attn', canonicalKey: '注意力机制', label: '注意力机制', kind: 'keyword', granularity: 2, parentIds: ['diff-ai'], difficulty: 5 },
      ];
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('knowledge-nav');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('nodes', 'readwrite');
        for (const node of nodes) tx.objectStore('nodes').put(node);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    });

    await page.goto('/tree');
    const conceptNodes = page.locator('.react-flow__node').filter({ has: page.locator('[data-tier]') });
    await expect.poll(async () => await conceptNodes.count(), { timeout: 15000 }).toBe(4);

    // 每个概念节点都挂难度刻度，且 1–5 的取值合法（模型给的 + 按层级估算混用）
    const levels = await conceptNodes.evaluateAll((els) =>
      els.map((el) => Number(el.querySelector('[data-difficulty]')?.getAttribute('data-difficulty') ?? 0)),
    );
    expect(levels.every((level) => level >= 1 && level <= 5)).toBe(true);
    expect(new Set(levels)).toEqual(new Set([1, 2, 4, 5]));
    // 根「计算机」没有模型难度 → 按层级估算为 1（界面用 tooltip 说明「估算」）
    const rootMeter = page.locator('.react-flow__node', { hasText: '计算机' }).locator('[data-difficulty]').first();
    await expect(rootMeter).toHaveAttribute('data-difficulty', '1');

    // 图例里能查到 5 级难度的读法
    await expect(page.getByRole('group', { name: '难度说明' })).toBeVisible();

    // 切「由易到难」：按难度分 5 条横带，上一带的每个点都在下一带上方
    await page.getByRole('button', { name: '由易到难' }).click();
    await expect.poll(async () => await page.locator('.react-flow__node').filter({ has: page.locator('[data-tier]') }).count(), { timeout: 15000 }).toBe(4);
    // 难度视图的特征是 5 条横带标尺（band 节点只在「由易到难」里出现）：
    // 等它们出来再量坐标，否则可能量到切布局前的旧位置（两个深度相同的节点同 y，偶发相等断言失败）
    await expect.poll(async () => await page.locator('.react-flow__node-band').count(), { timeout: 15000 }).toBe(5);
    const bands = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.react-flow__node [data-tier]'));
      return rows.map((el) => {
        const host = el.closest('.react-flow__node') ?? el;
        const rect = host.getBoundingClientRect();
        const level = Number((el as HTMLElement).getAttribute('data-difficulty') ?? el.querySelector('[data-difficulty]')?.getAttribute('data-difficulty') ?? 0);
        return { level, top: rect.top };
      });
    });
    const byLevel = new Map<number, number[]>();
    for (const row of bands) {
      const list = byLevel.get(row.level) ?? [];
      list.push(row.top);
      byLevel.set(row.level, list);
    }
    const orderedLevels = [...byLevel.keys()].sort((a, b) => a - b);
    for (let i = 1; i < orderedLevels.length; i += 1) {
      const upper = Math.max(...byLevel.get(orderedLevels[i - 1]!)!);
      const lower = Math.min(...byLevel.get(orderedLevels[i]!)!);
      expect(upper).toBeLessThan(lower);
    }

    // 学习过程中标注：节点页的「更多状态与学习记录」展开后有「难度 深入 4/5」
    await page.goto('/node/diff-rl');
    const nodeArticle = page.locator('article');
    const details = nodeArticle.locator('details').filter({ hasText: '更多状态与学习记录' }).first();
    await expect(details).toBeVisible({ timeout: 15000 });
    await details.locator('summary').click();
    await expect(nodeArticle.getByRole('img', { name: /难度 深入（4\/5）/ }).first()).toBeVisible({ timeout: 15000 });

    // 术语也带难度（术语难度 = 提到它的知识点里最难的一个）
    await page.goto('/terms');
    await expect(page.locator('[data-difficulty]').first()).toBeVisible({ timeout: 15000 });
    await expect(page.locator('[data-difficulty="4"]').first()).toBeVisible();
  });

  test('延伸出去、还没点开的点也带难度刻度（m06477）', async ({ page }) => {
    await page.goto('/entry');
    await page.evaluate(async () => {
      const prov = { model: 'seed', promptVersion: 'seed', generatedAt: Date.now() };
      const base = { aliases: [], provenance: prov };
      const nodes = [
        { ...base, id: 'pend-cs', canonicalKey: '计算机', label: '计算机', kind: 'direction', granularity: 0, parentIds: [] },
      ];
      const batches = [
        {
          id: 'pend-batch',
          parentNodeId: 'pend-cs',
          refreshIndex: 0,
          generatedAt: Date.now(),
          items: [
            // 模型给了难度 → 刻度照用，来源 model
            { label: '操作系统', canonicalKey: '操作系统', direction: 'vertical', relation: 'subtopic', reason: '更细一级的分支', difficulty: 3 },
            // 老批次没有难度 → 按「它会落在的层级」估算（root 深度 0 → 落在第 1 层 = 基础 2），来源 structure
            { label: '计算机网络', canonicalKey: '计算机网络', direction: 'vertical', relation: 'subtopic', reason: '更细一级的分支' },
          ],
        },
      ];
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('knowledge-nav');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['nodes', 'batches'], 'readwrite');
        for (const node of nodes) tx.objectStore('nodes').put(node);
        for (const batch of batches) tx.objectStore('batches').put(batch);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    });

    await page.goto('/tree');
    const pendingNodes = page.locator('.react-flow__node').filter({ has: page.locator('[data-pending="true"]') });
    await expect.poll(async () => await pendingNodes.count(), { timeout: 15000 }).toBe(2);

    // 每个幽灵点都有难度刻度（修前老批次没有 difficulty，一个刻度都不画）
    const meters = await pendingNodes.evaluateAll((els) =>
      els.map((el) => {
        const meter = el.querySelector('[data-difficulty]');
        return {
          level: meter === null ? null : Number(meter.getAttribute('data-difficulty')),
          source: meter === null ? null : meter.getAttribute('data-difficulty-source'),
        };
      }),
    );
    expect(meters.every((item) => item.level !== null && item.level >= 1 && item.level <= 5)).toBe(true);
    expect(meters.map((item) => item.source).sort()).toEqual(['model', 'structure']);
    expect(meters.map((item) => item.level).sort()).toEqual([2, 3]);
  });
});

test.describe('回到上次学习点（m07036）', () => {
  /** 播种：一棵小树 +（可选）两条访问记录，最近一条是「深度学习」。 */
  async function seedLastPoint(page: Page, withStates: boolean): Promise<void> {
    await page.goto('/entry');
    await page.evaluate(async ({ withStates }) => {
      const prov = { model: 'seed', promptVersion: 'seed', generatedAt: Date.now() };
      const base = { aliases: [], provenance: prov };
      const nodes = [
        { ...base, id: 'lp-cs', canonicalKey: '计算机', label: '计算机', kind: 'direction', granularity: 0, parentIds: [] },
        { ...base, id: 'lp-ml', canonicalKey: '机器学习', label: '机器学习', kind: 'keyword', granularity: 1, parentIds: ['lp-cs'] },
        { ...base, id: 'lp-dl', canonicalKey: '深度学习', label: '深度学习', kind: 'keyword', granularity: 2, parentIds: ['lp-ml'] },
        { ...base, id: 'lp-tf', canonicalKey: 'Transformer', label: 'Transformer', kind: 'keyword', granularity: 3, parentIds: ['lp-dl'] },
      ];
      const states = withStates
        ? [
            { nodeId: 'lp-ml', exposure: 'seen', mastery: 'understood', confidence: 0.5, evidence: [], visitCount: 1, lastVisitedAt: 1000, termOpenedKeys: [] },
            { nodeId: 'lp-dl', exposure: 'seen', mastery: 'unknown', confidence: 0, evidence: [], visitCount: 2, lastVisitedAt: 2000, termOpenedKeys: [] },
          ]
        : [];
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('knowledge-nav');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['nodes', 'states'], 'readwrite');
        for (const node of nodes) tx.objectStore('nodes').put(node);
        for (const state of states) tx.objectStore('states').put(state);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }, { withStates });
  }

  test('按钮定位到最近打开过的节点，并清掉会把它藏起来的筛选', async ({ page }) => {
    await seedLastPoint(page, true);
    await page.goto('/tree');
    const locate = page.locator('[data-last-point]');
    await expect(locate).toBeVisible();
    await expect(locate).toContainText('深度学习');
    await expect(locate).not.toContainText('机器学习');

    // 先把「大方向」这一层关掉——深度学习被藏起来；按钮不受过滤影响，点它应当自动清掉层级筛选
    await page.getByRole('group', { name: '按层级过滤' }).getByRole('button', { name: /^只看大方向/ }).click();
    await expect(page.locator('.react-flow__node', { hasText: '深度学习' })).toBeHidden();
    await locate.click();

    // 筛选被清掉、节点回来了，并带一过性高亮
    await expect(page.locator('.react-flow__node', { hasText: '深度学习' })).toBeVisible({ timeout: 15000 });
    await expect(page.locator('[data-flash="true"]')).toBeVisible();

    // 画面移到它身上：节点中心与画布中心足够近（整图适配时它在偏上位置）
    await expect.poll(async () => {
      const node = await page.locator('.react-flow__node', { hasText: '深度学习' }).boundingBox();
      const canvas = await page.locator('.kn-tree-canvas').boundingBox();
      if (node === null || canvas === null) return 9999;
      return Math.round(Math.hypot(node.x + node.width / 2 - (canvas.x + canvas.width / 2), node.y + node.height / 2 - (canvas.y + canvas.height / 2)));
    }, { timeout: 10000 }).toBeLessThan(80);

    // 高亮是一过性的（2.6s 后清掉），不残留成永久选中态
    await expect(page.locator('[data-flash="true"]')).toHaveCount(0, { timeout: 8000 });
  });

  test('没有学习记录时不显示这个按钮', async ({ page }) => {
    await seedLastPoint(page, false);
    await page.goto('/tree');
    await expect(page.locator('.react-flow__node', { hasText: '深度学习' })).toBeVisible({ timeout: 15000 });
    await expect(page.locator('[data-last-point]')).toHaveCount(0);
  });
});

test.describe('回退跳过知识树、回到所属知识点（m07198）', () => {
  /** 播种：计算机 → 机器学习 → 深度学习 三层知识点（无访问记录）。 */
  async function seedChain(page: Page): Promise<void> {
    await page.goto('/entry');
    await page.evaluate(async () => {
      const prov = { model: 'seed', promptVersion: 'seed', generatedAt: Date.now() };
      const base = { aliases: [], provenance: prov };
      const nodes = [
        { ...base, id: 'bt-cs', canonicalKey: '计算机', label: '计算机', kind: 'direction', granularity: 0, parentIds: [] },
        { ...base, id: 'bt-ml', canonicalKey: '机器学习', label: '机器学习', kind: 'keyword', granularity: 1, parentIds: ['bt-cs'] },
        { ...base, id: 'bt-dl', canonicalKey: '深度学习', label: '深度学习', kind: 'keyword', granularity: 2, parentIds: ['bt-ml'] },
      ];
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('knowledge-nav');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['nodes'], 'readwrite');
        for (const node of nodes) tx.objectStore('nodes').put(node);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    });
  }

  test('从树绕一圈再进节点：面包屑和回退都跳过知识树，直接回上一个知识点', async ({ page }) => {
    await seedChain(page);
    await page.goto('/tree');
    const treeNode = (label: string) => page.locator('.react-flow__node', { hasText: label }).first();
    await expect(treeNode('机器学习')).toBeVisible({ timeout: 15000 });
    await treeNode('机器学习').click();
    await expect(page).toHaveURL(/\/node\/bt-ml$/);

    // 从节点页走顶栏回知识树，再进另一个节点（正是用户 m07198 的操作路径）
    await page.getByRole('link', { name: '知识树' }).click();
    await expect(page).toHaveURL(/\/tree$/);
    await expect(treeNode('深度学习')).toBeVisible({ timeout: 15000 });
    await treeNode('深度学习').click();
    await expect(page).toHaveURL(/\/node\/bt-dl$/);

    const crumbs = page.getByRole('navigation', { name: '面包屑' });
    await expect(crumbs).toContainText('机器学习');
    await expect(crumbs).not.toContainText('知识树');

    await page.getByRole('button', { name: '回退' }).click();
    await expect(page).toHaveURL(/\/node\/bt-ml$/);
  });

  test('直接从知识树点进节点：回退回到它所属的父知识点，而不是知识树', async ({ page }) => {
    await seedChain(page);
    await page.goto('/tree');
    const target = page.locator('.react-flow__node', { hasText: '深度学习' }).first();
    await expect(target).toBeVisible({ timeout: 15000 });
    await target.click();
    await expect(page).toHaveURL(/\/node\/bt-dl$/);
    await page.getByRole('button', { name: '回退' }).click();
    await expect(page).toHaveURL(/\/node\/bt-ml$/);
  });
});

test.describe('同一站不重复压栈（m08186）', () => {
  /** 播种：计算机 → 机器学习 → 深度学习（无访问记录，树里可见）。 */
  async function seedChainForDedupe(page: Page): Promise<void> {
    await page.goto('/entry');
    await page.evaluate(async () => {
      const prov = { model: 'seed', promptVersion: 'seed', generatedAt: Date.now() };
      const base = { aliases: [], provenance: prov };
      const nodes = [
        { ...base, id: 'bt-cs', canonicalKey: '计算机', label: '计算机', kind: 'direction', granularity: 0, parentIds: [] },
        { ...base, id: 'bt-ml', canonicalKey: '机器学习', label: '机器学习', kind: 'keyword', granularity: 1, parentIds: ['bt-cs'] },
        { ...base, id: 'bt-dl', canonicalKey: '深度学习', label: '深度学习', kind: 'keyword', granularity: 2, parentIds: ['bt-ml'] },
      ];
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('knowledge-nav');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['nodes', 'viewStack', 'meta'], 'readwrite');
        for (const node of nodes) tx.objectStore('nodes').put(node);
        tx.objectStore('viewStack').clear();
        tx.objectStore('meta').put({ key: 'lastSavedAt', value: Date.now() });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    });
  }

  test('从知识树回到刚才那个节点：面包屑不出现相邻重复', async ({ page }) => {
    await seedChainForDedupe(page);
    const treeNode = (label: string) => page.locator('.react-flow__node', { hasText: label }).first();
    const crumbs = page.getByRole('navigation', { name: '面包屑' });

    // 树里点「机器学习」→ 节点页（栈：[机器学习]）
    await page.goto('/tree');
    await expect(treeNode('机器学习')).toBeVisible({ timeout: 15000 });
    await treeNode('机器学习').click();
    await expect(page).toHaveURL(/\/node\/bt-ml$/);
    await expect(crumbs.getByRole('button')).toHaveCount(0);

    // 顶栏回知识树，再点同一个「机器学习」——旧实现会再压一层，面包屑变成「机器学习 › 机器学习」
    await page.getByRole('link', { name: '知识树' }).click();
    await expect(page).toHaveURL(/\/tree$/);
    await expect(treeNode('机器学习')).toBeVisible({ timeout: 15000 });
    await treeNode('机器学习').click();
    await expect(page).toHaveURL(/\/node\/bt-ml$/);
    await expect(crumbs.getByRole('button')).toHaveCount(0);
    // 面包屑整行只该有当前节点名，且不重复
    const crumbText = (await crumbs.textContent()) ?? '';
    expect(crumbText.split('机器学习').length - 1).toBe(1);
  });
});

test.describe('面包屑跳转不被旧栈项类型打断（m07333）', () => {
  /**
   * 播种三层知识点 + 一条「type 不认识、nodeId 有效」的旧栈项（旧版本/手工导入的历史数据）。
   * 症状：面包屑靠 nodeId 显示「机器学习」，但 routeForEntry 走 default 分支 → /entry。
   */
  async function seedLegacyStack(page: Page): Promise<void> {
    await page.goto('/entry');
    await page.evaluate(async () => {
      const prov = { model: 'seed', promptVersion: 'seed', generatedAt: Date.now() };
      const base = { aliases: [], provenance: prov };
      const nodes = [
        { ...base, id: 'bt-cs', canonicalKey: '计算机', label: '计算机', kind: 'direction', granularity: 0, parentIds: [] },
        { ...base, id: 'bt-ml', canonicalKey: '机器学习', label: '机器学习', kind: 'keyword', granularity: 1, parentIds: ['bt-cs'] },
        { ...base, id: 'bt-rl', canonicalKey: '强化学习', label: '强化学习', kind: 'keyword', granularity: 2, parentIds: ['bt-ml'] },
      ];
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('knowledge-nav');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['nodes', 'viewStack', 'meta'], 'readwrite');
        for (const node of nodes) tx.objectStore('nodes').put(node);
        tx.objectStore('viewStack').clear();
        // 旧版本写下的 type：本版本不认识，但 nodeId 依然有效
        tx.objectStore('viewStack').put({ type: 'node', nodeId: 'bt-ml', viewId: 'view-legacy-ml', enteredAt: 1000 });
        tx.objectStore('viewStack').put({ type: 'node-content', nodeId: 'bt-rl', viewId: 'view-rl', enteredAt: 2000 });
        tx.objectStore('meta').put({ key: 'lastSavedAt', value: Date.now() });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    });
  }

  test('旧栈项：点面包屑「机器学习」进节点页，不退回入口', async ({ page }) => {
    await seedLegacyStack(page);
    await page.goto('/node/bt-rl');
    const crumbs = page.getByRole('navigation', { name: '面包屑' });
    await expect(crumbs).toContainText('机器学习');
    await crumbs.getByRole('button', { name: '机器学习' }).click();
    await expect(page).toHaveURL(/\/node\/bt-ml$/);
    expect(new URL(page.url()).pathname).not.toContain('/entry');
    await expect(page.getByRole('heading', { level: 1, name: '机器学习' })).toBeVisible({ timeout: 15000 });
    // 归一化后该站是普通知识点，不再是「再压一个同内容栈项」——面包屑上不该再出现可点的重复项
    await expect(crumbs.getByRole('button')).toHaveCount(0);
  });
});

test.describe('书签：想学清单与回到收藏处（m09891）', () => {
  /** 走到第一个知识点页（有正文与候选）。 */
  async function openFirstNode(page: Page): Promise<void> {
    await pickDirection(page);
    await page.getByRole('button', { name: '跳过自述，直接小测' }).click();
    await answerUntilReport(page);
    await page.getByRole('button', { name: '进入' }).first().click();
    await expect(page.getByText('继续探索')).toBeVisible();
  }

  async function candidateLabels(page: Page): Promise<string[]> {
    const texts = await page.locator('aside .truncate.text-sm.font-medium').allInnerTexts();
    return texts.map((text) => text.trim());
  }

  function candidateButtons(page: Page) {
    return page.locator('aside button').filter({ has: page.locator('span.h-6') });
  }

  async function openBookmarks(page: Page): Promise<void> {
    await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: /书签/ }).click();
    await expect(page).toHaveURL(/\/bookmarks$/);
    await expect(page.getByRole('heading', { level: 1, name: '书签' })).toBeVisible();
  }

  test('一次收藏多个候选、只进其中一个：学完的自动标已学，剩下的还在清单里', async ({ page }) => {
    await openFirstNode(page);
    const labels = await candidateLabels(page);
    expect(labels.length).toBeGreaterThanOrEqual(3);

    for (const label of labels.slice(0, 3)) {
      await page.getByRole('button', { name: '把候选收进书签：' + label }).click();
    }
    await expect(page.getByLabel('待学书签 3 条')).toBeVisible();

    // 只进第一个（用户原话：突然出现多个想学的，只能进入其中一个）
    await candidateButtons(page).first().click();
    await expect(page.locator('main h1').first()).toContainText(labels[0]!);

    await openBookmarks(page);
    // 默认只列待学：刚学完那条自动归到「已学」，剩下两条还在原地等着
    await expect(page.locator('[data-bookmark]')).toHaveCount(2);
    await expect(page.locator('[data-status="pending"]')).toHaveCount(2);
    await expect(page.getByText('待学 2', { exact: true })).toBeVisible();
    await expect(page.getByText('已学 1', { exact: true })).toBeVisible();
    await page.getByRole('group', { name: '按状态筛选书签' }).getByRole('button', { name: /全部/ }).click();
    await expect(page.locator('[data-bookmark]')).toHaveCount(3);
    await expect(page.locator('[data-status="done"]')).toHaveCount(1);
    await expect(page.locator('[data-bookmark="' + labels[0] + '"]')).toHaveAttribute('data-status', 'done');
  });

  test('回到收藏处：回到当时那一页，剩下的候选还在原地，另一条书签仍待学', async ({ page }) => {
    await openFirstNode(page);
    const parentTitle = (await page.locator('main h1').first().innerText()).trim();
    const labels = await candidateLabels(page);
    expect(labels.length).toBeGreaterThanOrEqual(3);

    for (const label of labels.slice(1, 3)) {
      await page.getByRole('button', { name: '把候选收进书签：' + label }).click();
    }
    await candidateButtons(page).first().click();
    await expect(page.locator('main h1').first()).toContainText(labels[0]!);

    await openBookmarks(page);
    await page.getByRole('button', { name: '回到收藏 ' + labels[1] + ' 时那一页' }).click();
    await expect(page).toHaveURL(/\/node\//);
    await expect(page.locator('main h1').first()).toContainText(parentTitle);
    await expect(page.getByText('继续探索')).toBeVisible();
    // 同一批候选原地还在（不是重新生成的一批）
    expect(await candidateLabels(page)).toEqual(labels);

    await openBookmarks(page);
    await expect(page.locator('[data-status="pending"]')).toHaveCount(2);
  });

  test('从书签直接开始学：这时才建节点，并挂到收藏时那一页下面（不留孤根）', async ({ page }) => {
    await openFirstNode(page);
    const labels = await candidateLabels(page);
    await page.getByRole('button', { name: '把候选收进书签：' + labels[1]! }).click();
    await openBookmarks(page);
    await page.getByRole('button', { name: '开始学 ' + labels[1] }).click();
    await expect(page).toHaveURL(/\/node\//);
    await expect(page.locator('main h1').first()).toContainText(labels[1]!);
    await expect(page.getByRole('button', { name: '回退' })).toBeVisible();
    // 回退应回到收藏时那一页，而不是入口
    await page.getByRole('button', { name: '回退' }).click();
    await expect(page.locator('main h1').first()).toContainText('计算机');
  });

  test('快捷键：Shift+1 收藏候选、S 收藏当前知识点、Alt+B 打开书签页', async ({ page }) => {
    await openFirstNode(page);
    const labels = await candidateLabels(page);
    await page.locator('main h1').first().click();
    await page.keyboard.press('Shift+Digit1');
    await expect(page.getByLabel('待学书签 1 条')).toBeVisible();
    await expect(page.getByRole('button', { name: '取消收藏候选 ' + labels[0] })).toHaveAttribute('aria-pressed', 'true');
    // m11613：B 让给浏览器/输入法，收藏改成 S；Alt+B 单独负责打开书签页
    await page.keyboard.press('s');
    await expect(page.getByLabel('待学书签 2 条')).toBeVisible();
    await expect(page.getByRole('button', { name: '取消收藏当前知识点' })).toBeVisible();
    // 再按一次取消，计数回落
    await page.keyboard.press('s');
    await expect(page.getByLabel('待学书签 1 条')).toBeVisible();

    await page.keyboard.press('Alt+KeyB');
    await expect(page).toHaveURL(/\/bookmarks$/);
    await expect(page.getByRole('heading', { level: 1, name: '书签' })).toBeVisible();
  });

  test('正文关键词胶囊上的书签按钮：收藏但不跳转（URL 不变）', async ({ page }) => {
    await openFirstNode(page);
    const kwBookmark = page.locator('button[aria-label^="把「"]').first();
    await expect(kwBookmark).toBeVisible();
    // m11613 图一：实心药丸挂在外层 span（背景/边框/圆角/裁剪），左右两个 button 只是透明热区——
    // 接缝处不再透出父级纸底，也不会出现「只填了一半」
    // 关键词胶囊外层是 span.kn-capsule；术语胶囊是 button.kn-capsule（单按钮，别混淆）
    const shell = page.locator('article span.kn-capsule').first();
    // U7 把 teal 调深，保证白字对比度；仍应是实心绿底
    await expect(shell).toHaveCSS('background-color', 'rgb(56, 111, 70)');
    await expect(shell).toHaveCSS('overflow', 'hidden');
    expect(
      await shell.evaluate((el) => el.querySelector('button') !== null && getComputedStyle(el.querySelector('button') as HTMLElement).backgroundColor),
    ).toBe('rgba(0, 0, 0, 0)');
    const url = page.url();
    await kwBookmark.click();
    expect(page.url()).toBe(url);
    await expect(page.getByLabel('待学书签 1 条')).toBeVisible();
    await expect(page.locator('main h1').first()).toContainText('计算机');
    // 左半边仍然是「进去学」，两个动作互不干扰
    await page.locator('main').getByRole('button', { name: '数据库', exact: true }).click();
    await expect(page.locator('main h1').first()).toContainText('数据库');
  });

  test('刷新后书签仍在（write-through 持久化）', async ({ page }) => {
    await openFirstNode(page);
    const labels = await candidateLabels(page);
    for (const label of labels.slice(0, 2)) {
      await page.getByRole('button', { name: '把候选收进书签：' + label }).click();
    }
    await expect(page.getByLabel('待学书签 2 条')).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('待学书签 2 条')).toBeVisible();
    await openBookmarks(page);
    await expect(page.locator('[data-bookmark]')).toHaveCount(2);
    await expect(page.locator('[data-status="pending"]')).toHaveCount(2);
  });

  test('H4：收藏不建节点、不烧 token——知识树节点数前后一致', async ({ page }) => {
    await openFirstNode(page);
    const nodeUrl = page.url();
    await page.goto('/tree');
    const beforeCount = await page.locator('.react-flow__node').count();
    await page.goto(nodeUrl);
    await expect(page.getByText('继续探索')).toBeVisible();
    const labels = await candidateLabels(page);
    for (const label of labels.slice(0, 3)) {
      await page.getByRole('button', { name: '把候选收进书签：' + label }).click();
    }
    await expect(page.getByLabel('待学书签 3 条')).toBeVisible();
    await page.goto('/tree');
    expect(await page.locator('.react-flow__node').count()).toBe(beforeCount);
  });

  test('移除书签可撤销', async ({ page }) => {
    await page.goto('/bookmarks');
    await expect(page.getByText('书签还是空的')).toBeVisible();

    await openFirstNode(page);
    const labels = await candidateLabels(page);
    await page.getByRole('button', { name: '把候选收进书签：' + labels[0]! }).click();
    await openBookmarks(page);
    await page.getByRole('button', { name: '移除书签 ' + labels[0] }).click();
    await expect(page.locator('[data-bookmark]')).toHaveCount(0);
    await page.getByRole('button', { name: '撤销' }).click();
    await expect(page.locator('[data-bookmark]')).toHaveCount(1);
  });

  test('按收藏位置分组：组头能一次回到那一页', async ({ page }) => {
    await openFirstNode(page);
    const labels = await candidateLabels(page);
    for (const label of labels.slice(0, 2)) {
      await page.getByRole('button', { name: '把候选收进书签：' + label }).click();
    }
    await openBookmarks(page);
    await expect(page.getByText('收藏于 计算机').first()).toBeVisible();
    await page.getByRole('button', { name: '回到 计算机 这一页' }).click();
    await expect(page).toHaveURL(/\/node\//);
    await expect(page.locator('main h1').first()).toContainText('计算机');
    expect(await candidateLabels(page)).toEqual(labels);
  });
});


test.describe('知识树悬停高亮（m10313）', () => {
  /** 4 个概念、3 条 parent 边：悬停中间层能同时看到上游与下游邻居。 */
  async function seedHoverTree(page: Page): Promise<void> {
    await page.goto('/entry');
    await page.evaluate(async () => {
      const prov = { model: 'seed', promptVersion: 'seed', generatedAt: Date.now() };
      const base = { aliases: [], provenance: prov };
      const nodes = [
        { ...base, id: 'hov-cs', canonicalKey: '计算机', label: '计算机', kind: 'direction', granularity: 0, parentIds: [] },
        { ...base, id: 'hov-ai', canonicalKey: '人工智能', label: '人工智能', kind: 'keyword', granularity: 1, parentIds: ['hov-cs'], difficulty: 2 },
        { ...base, id: 'hov-rl', canonicalKey: '强化学习', label: '强化学习', kind: 'keyword', granularity: 2, parentIds: ['hov-ai'], difficulty: 4 },
        { ...base, id: 'hov-attn', canonicalKey: '注意力机制', label: '注意力机制', kind: 'keyword', granularity: 2, parentIds: ['hov-ai'], difficulty: 5 },
      ];
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('knowledge-nav');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('nodes', 'readwrite');
        for (const node of nodes) tx.objectStore('nodes').put(node);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    });
  }

  /** 每条边当前的 stroke-width（逐边比较，不假设绝对值）。 */
  const edgeWidths = (page: Page) =>
    page.locator('.react-flow__edge path.react-flow__edge-path').evaluateAll((els) =>
      els.map((el) => Number.parseFloat(getComputedStyle(el).strokeWidth) || 0),
    );

  test('悬停节点：焦点环出现、邻域外淡出、相关边加粗（悬停看与全部显示都要生效）', async ({ page }) => {
    await seedHoverTree(page);
    await page.goto('/tree');
    const concepts = page.locator('.react-flow__node').filter({ has: page.locator('[data-tier]') });
    await expect.poll(async () => await concepts.count(), { timeout: 15000 }).toBe(4);

    const node = page.locator('.react-flow__node', { hasText: '强化学习' }).first();
    await expect(node).toBeVisible();

    // 悬停看（默认）：悬停前没有任何高亮，悬停后焦点环只有 1 个
    await expect(page.locator('.kn-tree-hover')).toHaveCount(0);
    const beforeWidths = await edgeWidths(page);
    await node.hover();
    await expect(page.locator('.kn-tree-hover')).toHaveCount(1);
    const afterWidths = await edgeWidths(page);
    expect(afterWidths.reduce((a, b) => a + b, 0)).toBeGreaterThan(beforeWidths.reduce((a, b) => a + b, 0));

    // 邻域外淡出：dim 落在节点内层（opacity-30），不是 React Flow 的 wrapper
    const dimFlags = await concepts.evaluateAll((els) =>
      els.map((el) => el.querySelector('[class*="opacity-30"]') !== null),
    );
    expect(dimFlags.some(Boolean)).toBe(true);
    expect(dimFlags.some((dim) => !dim)).toBe(true);
    await expect(node.locator('[class*="opacity-30"]')).toHaveCount(0);

    // 全部显示（用户报的「某个条件下」）：线都在，悬停仍要能加粗这一簇
    await page.getByRole('button', { name: '全部显示', exact: true }).click();
    await page.mouse.move(10, 10);
    await expect(page.locator('.kn-tree-hover')).toHaveCount(0);
    const allBefore = await edgeWidths(page);
    await node.hover();
    await expect(page.locator('.kn-tree-hover')).toHaveCount(1);
    const allAfter = await edgeWidths(page);
    expect(allAfter.reduce((a, b) => a + b, 0)).toBeGreaterThan(allBefore.reduce((a, b) => a + b, 0));
  });

  test('悬停难度标尺不淡出整张图（m10313 的过滤条件）', async ({ page }) => {
    await seedHoverTree(page);
    await page.goto('/tree');
    await expect.poll(async () => await page.locator('.react-flow__node').filter({ has: page.locator('[data-tier]') }).count(), { timeout: 15000 }).toBe(4);
    await page.getByRole('button', { name: '由易到难' }).click();
    const band = page.locator('.react-flow__node').filter({ has: page.locator('[data-band]') }).first();
    await expect(band).toBeVisible({ timeout: 15000 });
    await band.hover();
    // 标尺只是刻度：悬停它不该给任何概念节点打 dim（dim 落在内层 opacity-30/opacity-25）
    const dimmed = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.react-flow__node')).filter(
        (el) => el.querySelector('[class*="opacity-30"], [class*="opacity-25"]') !== null,
      ).length,
    );
    expect(dimmed).toBe(0);
  });
});

test.describe('暗色主题与卡片硬投影（m10350）', () => {
  test('主题名对得上像素；暗色下卡片硬投影不再是亮色纸边', async ({ page }) => {
    await gotoSettingsTab(page, 'learn');
    const themeSelect = page.locator('#theme');
    await expect(themeSelect.locator('option[value="light"]')).toHaveText(/暖纸/);
    await expect(themeSelect.locator('option[value="dark"]')).toHaveText(/夜营/);

    // 亮色：硬投影是米黄纸边（#e2d7bd）
    const lightShadow = await page.locator('.shadow-card').first().evaluate((el) => getComputedStyle(el).boxShadow);
    expect(lightShadow).toContain('rgb(226, 215, 189)');

    await themeSelect.selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const darkShadow = await page.locator('.shadow-card').first().evaluate((el) => getComputedStyle(el).boxShadow);
    expect(darkShadow).toContain('rgb(16, 21, 12)');
    expect(darkShadow).not.toContain('rgb(226, 215, 189)');

    // 暗色下卡片描边也不能是亮色的浅边（白边问题的另一半）
    const darkBorder = await page.locator('.shadow-card').first().evaluate((el) => getComputedStyle(el).borderColor);
    expect(darkBorder).not.toBe('rgb(226, 215, 189)');
  });
});


test.describe('入口换一批（M10.4）', () => {
  test('顶层：36 学科池每批 12 个，换一批整批全换、轮完回第 1 批（零 token）', async ({ page }) => {
    await page.goto('/entry');
    const label = page.getByText(/全部方向 · 第 \d \/ 3 批/);
    const chips = page.locator('main div.kn-stagger').first().getByRole('button');

    await expect(label).toHaveText('全部方向 · 第 1 / 3 批');
    // m14372：根层只保留「全部方向 · 第 N / 3 批」一处上下文，不再叠一条同名的面包屑
    await expect(page.getByRole('navigation', { name: '方向路径' })).toHaveCount(0);
    await expect(chips).toHaveCount(12);
    const first = (await chips.allInnerTexts()).map((text) => text.trim());
    expect(first).toContain('计算机');

    // 换一批：第 2 批，与第 1 批交集 0
    await page.getByRole('button', { name: '换一批', exact: true }).click();
    await expect(label).toHaveText('全部方向 · 第 2 / 3 批');
    const second = (await chips.allInnerTexts()).map((text) => text.trim());
    expect(second).toHaveLength(12);
    expect(second.filter((text) => first.includes(text))).toEqual([]);
    expect(second).toContain('天文学');

    // 第 3 批，再换一次回到第 1 批（36 个方向的池子正好 3 批）
    await page.getByRole('button', { name: '换一批', exact: true }).click();
    await expect(label).toHaveText('全部方向 · 第 3 / 3 批');
    const third = (await chips.allInnerTexts()).map((text) => text.trim());
    expect(third.filter((text) => second.includes(text))).toEqual([]);
    await page.getByRole('button', { name: '换一批', exact: true }).click();
    await expect(label).toHaveText('全部方向 · 第 1 / 3 批');
    expect((await chips.allInnerTexts()).map((text) => text.trim())).toEqual(first);
  });

  test('R 键：顶层按 R 免费换批；子方向层按 R 整批换（与上一批交集 0），输入框里打 r 不换批', async ({ page }) => {
    await page.goto('/entry');
    const label = page.getByText(/全部方向 · 第 \d \/ 3 批/);
    await expect(label).toHaveText('全部方向 · 第 1 / 3 批');

    // 顶层 R：零 token 轮换（36 个方向 3 批，轮一圈回到第 1 批）
    await page.keyboard.press('r');
    await expect(label).toHaveText('全部方向 · 第 2 / 3 批');
    await page.keyboard.press('r');
    await expect(label).toHaveText('全部方向 · 第 3 / 3 批');
    await page.keyboard.press('r');
    await expect(label).toHaveText('全部方向 · 第 1 / 3 批');

    // 进子方向层：点计算机 → 详情门确认
    await page.getByRole('button', { name: '计算机', exact: true }).click();
    await page.getByRole('button', { name: '确认选这个方向' }).click();
    const subLabel = page.getByText(/子方向 · 第 \d 批/);
    const subChips = page.locator('main div.kn-stagger').first().getByRole('button');
    await expect(subLabel).toHaveText('子方向 · 第 1 批');
    await expect(page.getByRole('navigation', { name: '方向路径' })).toBeVisible();
    await expect(subChips).toHaveCount(8);
    const first = (await subChips.allInnerTexts()).map((text) => text.trim());

    // 子方向 R：整批换，新批与上一批交集 0
    await page.keyboard.press('r');
    await expect(subLabel).toHaveText('子方向 · 第 2 批');
    await expect(subChips).toHaveCount(8);
    const second = (await subChips.allInnerTexts()).map((text) => text.trim());
    expect(second.filter((text) => first.includes(text))).toEqual([]);

    // 焦点在自定义方向输入框时打 r：只输入字符，不换批
    const input = page.getByPlaceholder(/自定义子方向/);
    await input.click();
    await input.type('r');
    await expect(input).toHaveValue('r');
    await expect(subLabel).toHaveText('子方向 · 第 2 批');
  });

  test('子方向看遍：mock 诚实给 leaf「已到合适粒度」，可看回上一批（不花 token）', async ({ page }) => {
    await page.goto('/entry');
    await page.getByRole('button', { name: '计算机', exact: true }).click();
    await page.getByRole('button', { name: '确认选这个方向' }).click();
    const subLabel = page.getByText(/子方向 · 第 \d 批/);
    const subChips = page.locator('main div.kn-stagger').first().getByRole('button');
    await expect(subLabel).toHaveText('子方向 · 第 1 批');
    const first = (await subChips.allInnerTexts()).map((text) => text.trim());

    await page.getByRole('button', { name: '换一批', exact: true }).click();
    await expect(subLabel).toHaveText('子方向 · 第 2 批');
    const second = (await subChips.allInnerTexts()).map((text) => text.trim());
    expect(second).toHaveLength(8);

    // mock 的子方向表每方向 16 个：第 3 批已无未看过的真实分支 → 诚实 leaf
    await page.getByRole('button', { name: '换一批', exact: true }).click();
    await expect(page.getByText('「计算机」已到合适粒度')).toBeVisible();
    await expect(page.getByRole('button', { name: '看回上一批' })).toBeVisible();

    // 看回上一批：回到第 2 批那 8 个（命中缓存，免费）
    await page.getByRole('button', { name: '看回上一批' }).click();
    await expect(subLabel).toHaveText('子方向 · 第 2 批');
    expect((await subChips.allInnerTexts()).map((text) => text.trim())).toEqual(second);
    expect(first).not.toEqual([]);
  });
});


/* ==================================================================== */
/* M7 / M8 / M9（OUTLINE-NEXT + M10 之后的批次）：新批次专项 e2e        */
/* ==================================================================== */

test.describe('设置页分组与检查更新（M8.2 / M8.3）', () => {
  test('五个分组 tab：默认模型、hash 深链、键盘切换、高级参数折叠', async ({ page }) => {
    await page.goto('/settings');
    await expect(page).toHaveURL(/\/settings$/);

    const tablist = page.getByRole('tablist', { name: '设置分组' });
    await expect(tablist.getByRole('tab')).toHaveCount(5);
    for (const label of ['模型', '学习', '数据', '成本', '关于']) {
      await expect(tablist.getByRole('tab', { name: label, exact: true })).toBeVisible();
    }
    // 默认「模型」：不写 hash，先只问「先用示例试试」；连接字段默认收起
    await expect(tablist.getByRole('tab', { name: '模型', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel')).toHaveAttribute('id', 'panel-model');
    const sampleSwitch = page.getByRole('switch', { name: '先用示例试试' });
    await expect(sampleSwitch).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByLabel('API Key', { exact: true })).toHaveCount(0);
    await sampleSwitch.click();
    await expect(page.getByLabel('API Key', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Base URL', { exact: true })).toBeVisible();

    // 深链 #data：直接落到数据分组
    await page.goto('/settings#data');
    await expect(page.getByRole('tab', { name: '数据', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel')).toHaveAttribute('id', 'panel-data');
    await expect(page.getByRole('button', { name: '导出', exact: true })).toBeVisible();

    // 键盘 →：数据 → 成本，hash 同步
    await page.getByRole('tab', { name: '数据', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: '成本', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page).toHaveURL(/#cost$/);

    // Home / End：首尾
    await page.keyboard.press('End');
    await expect(page.getByRole('tab', { name: '关于', exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Home');
    await expect(page.getByRole('tab', { name: '模型', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page).toHaveURL(/\/settings$/);

    // 学习分组：高级参数默认折叠，展开后才看到 Elo 系数
    await page.goto('/settings#learn');
    const details = page.locator('details').filter({ hasText: '高级参数' }).first();
    await expect(details).toBeVisible();
    await expect(details.getByLabel('置信度算法')).toBeHidden();
    await details.locator('summary').click();
    await expect(details.getByLabel('置信度算法')).toBeVisible();
  });

  test('检查更新：已是最新 / 发现新版本 / 失败三态（请求被拦截，不真联网）', async ({ page }) => {
    await page.goto('/settings#about');
    await expect(page.getByText(/当前版本 v\d+\.\d+\.\d+/)).toBeVisible();
    const versionText = await page.getByText(/当前版本 v\d+\.\d+\.\d+/).innerText();
    const current = /v(\d+\.\d+\.\d+)/.exec(versionText)?.[1] ?? '';

    const jsonOk = (body: unknown) => ({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify(body),
    });

    // ① 与当前版本相同 → 已是最新
    await page.route('**/registry.npmjs.org/**', (route) => route.fulfill(jsonOk({ version: current })));
    await page.route('**/api.github.com/**', (route) =>
      route.fulfill(jsonOk({ tag_name: 'v' + current, html_url: 'https://example.test/release', body: 'notes', assets: [] })),
    );
    await page.getByRole('button', { name: '检查更新', exact: true }).click();
    await expect(page.getByText(new RegExp('已是最新（v' + current.replace(/\./g, '\\.') + '）'))).toBeVisible();

    // ② npm 上有更高版本 → 发现新版本 + 查看 npm 包
    await page.unroute('**/registry.npmjs.org/**');
    await page.unroute('**/api.github.com/**');
    await page.route('**/registry.npmjs.org/**', (route) => route.fulfill(jsonOk({ version: '9.9.9' })));
    await page.route('**/api.github.com/**', (route) =>
      route.fulfill(
        jsonOk({
          tag_name: 'v9.9.9',
          html_url: 'https://example.test/release-9',
          body: '## 9.9.9\n- 修好了很多事',
          assets: [{ name: 'knowledge-nav-9.9.9-win-x64-setup.exe', browser_download_url: 'https://example.test/setup.exe', size: 1024 }],
        }),
      ),
    );
    await page.getByRole('button', { name: '检查更新', exact: true }).click();
    await expect(page.getByText('发现新版本 v9.9.9')).toBeVisible();
    await expect(page.getByRole('link', { name: /查看 npm 包/ })).toBeVisible();

    // ③ npm 500 → 失败态（带重试，不抛未捕获错误）
    await page.unroute('**/registry.npmjs.org/**');
    await page.route('**/registry.npmjs.org/**', (route) => route.fulfill({ status: 500, headers: { 'access-control-allow-origin': '*' }, body: 'boom' }));
    await page.getByRole('button', { name: '检查更新', exact: true }).click();
    await expect(page.getByText(/HTTP 500/)).toBeVisible();
    await expect(page.getByRole('button', { name: '重试', exact: true })).toBeVisible();
  });
});

test.describe('右键悬浮详细（M8.1，m10160）', () => {
  /** 播种：计算机 → 机器学习 → 深度学习（父边齐全，树里可见）。 */
  async function seedNodes(page: Page): Promise<void> {
    await page.goto('/entry');
    await page.evaluate(async () => {
      const prov = { model: 'seed', promptVersion: 'seed', generatedAt: Date.now() };
      const base = { aliases: [], provenance: prov };
      const nodes = [
        { ...base, id: 'ctx-cs', canonicalKey: '计算机', label: '计算机', kind: 'direction', granularity: 0, parentIds: [] },
        { ...base, id: 'ctx-ml', canonicalKey: '机器学习', label: '机器学习', kind: 'keyword', granularity: 1, parentIds: ['ctx-cs'] },
        { ...base, id: 'ctx-dl', canonicalKey: '深度学习', label: '深度学习', kind: 'keyword', granularity: 2, parentIds: ['ctx-ml'] },
      ];
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('knowledge-nav');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['nodes'], 'readwrite');
        for (const node of nodes) tx.objectStore('nodes').put(node);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    });
  }

  test('知识树右键节点：菜单三项，悬浮详细开窗但不导航、Esc 只关最上层', async ({ page }) => {
    await seedNodes(page);
    await page.goto('/tree');
    const target = page.locator('.react-flow__node', { hasText: '机器学习' }).first();
    await expect(target).toBeVisible({ timeout: 15000 });

    await target.click({ button: 'right' });
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    for (const label of ['进入学习', '悬浮详细', '收藏']) {
      await expect(menu.getByRole('menuitem', { name: label })).toBeVisible();
    }

    await menu.getByRole('menuitem', { name: '悬浮详细' }).click();
    await expect(menu).toBeHidden();
    await expect(page).toHaveURL(/\/tree$/); // 不导航、不压栈
    const dialog = page.getByRole('dialog', { name: '机器学习' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-modal', 'false');
    await expect(dialog.getByText('知识点 · T6')).toBeVisible();
    // 正文（mock T6）真的渲染进窗里
    await expect(dialog.getByRole('heading', { name: '机器学习' })).toBeVisible({ timeout: 15000 });

    // Esc 关窗，页面仍在知识树
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/\/tree$/);
  });

  test('节点页右键术语：悬浮详细开 T8 窗不导航，右键关键词可直接进入学习', async ({ page }) => {
    await seedNodes(page);
    await page.goto('/node/ctx-ml');
    await expect(page.locator('main h1').first()).toContainText('机器学习');
    const nodeUrl = page.url();

    // 右键正文里的术语胶囊「相关术语：泛化」
    const termCapsule = page.locator('main').getByRole('button', { name: /相关术语：泛化/ }).first();
    await expect(termCapsule).toBeVisible({ timeout: 15000 });
    await termCapsule.click({ button: 'right' });
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    for (const label of ['看简介', '悬浮详细', '在新页打开']) {
      await expect(menu.getByRole('menuitem', { name: label })).toBeVisible();
    }
    await expect(menu.getByRole('menuitem', { name: /收藏|取消收藏/ })).toBeVisible();

    await menu.getByRole('menuitem', { name: '悬浮详细' }).click();
    await expect(page).toHaveURL(nodeUrl); // 不导航
    const dialog = page.getByRole('dialog', { name: '泛化' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('术语 · 详解 · T8')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // 右键关键词「监督学习」→ 进入学习（这条路径必须真的建点并导航）
    const kwCapsule = page.locator('main').getByRole('button', { name: '监督学习', exact: true }).first();
    await expect(kwCapsule).toBeVisible({ timeout: 15000 });
    await kwCapsule.click({ button: 'right' });
    await expect(menu).toBeVisible();
    await menu.getByRole('menuitem', { name: '进入学习' }).click();
    await expect(page).toHaveURL(/\/node\/[^/]+$/);
    await expect(page).not.toHaveURL(nodeUrl);
    await expect(page.locator('main h1').first()).toContainText('监督学习');
  });
});

test.describe('未知节点与同义词复用（M7.1 / M7.3）', () => {
  test('未知节点页点「仍然学这个关键词」才建点，并复用别名命中的既有节点', async ({ page }) => {
    await page.goto('/entry');
    await page.evaluate(async () => {
      const prov = { model: 'seed', promptVersion: 'seed', generatedAt: Date.now() };
      const node = {
        aliases: ['LLM'],
        provenance: prov,
        id: 'ident-llm',
        canonicalKey: 'llm-node',
        label: '大语言模型',
        kind: 'keyword',
        granularity: 2,
        parentIds: [],
      };
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('knowledge-nav');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['nodes'], 'readwrite');
        tx.objectStore('nodes').put(node);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    });

    // 链接里放别名「LLM」：按 nodeId 找不到 → 未知节点页（不自动建点）
    await page.goto('/node/' + encodeURIComponent('LLM'));
    await expect(page.getByText('没有找到这个节点')).toBeVisible();
    expect(await page.getByRole('button', { name: '仍然学这个关键词' }).count()).toBe(1);
    const before = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('knowledge-nav');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return await new Promise<number>((resolve, reject) => {
        const tx = db.transaction(['nodes'], 'readonly');
        const count = tx.objectStore('nodes').count();
        count.onsuccess = () => resolve(count.result);
        count.onerror = () => reject(count.error);
      });
    });

    await page.getByRole('button', { name: '仍然学这个关键词' }).click();
    // 别名层命中：复用 ident-llm，而不是新建一个 LLM 节点
    await expect(page).toHaveURL(/\/node\/ident-llm$/);
    await expect(page.locator('main h1').first()).toContainText('大语言模型');
    const after = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('knowledge-nav');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return await new Promise<number>((resolve, reject) => {
        const tx = db.transaction(['nodes'], 'readonly');
        const count = tx.objectStore('nodes').count();
        count.onsuccess = () => resolve(count.result);
        count.onerror = () => reject(count.error);
      });
    });
    expect(after).toBe(before);
  });
});

test.describe('术语页点术语先简介（M7.2，m10163）', () => {
  test('术语页正文里的术语胶囊 → 简介弹窗不压栈；「详细」才进新术语页', async ({ page }) => {
    await page.goto('/term/' + encodeURIComponent('损失函数'));
    await expect(page.locator('main h1').first()).toContainText('损失函数');
    const termUrl = page.url();

    // T8 mock 正文含 [[term:梯度|梯度]]
    const capsule = page.locator('main').getByRole('button', { name: /梯度/ }).first();
    await expect(capsule).toBeVisible({ timeout: 15000 });
    await capsule.click();
    const win = page.getByRole('dialog', { name: '术语：梯度' });
    await expect(win).toBeVisible();
    await expect(win.getByRole('tab', { name: '简介' })).toHaveAttribute('aria-selected', 'true');
    await expect(page).toHaveURL(termUrl); // H8：先简介，不压栈

    await win.getByRole('tab', { name: '详解' }).click();
    await win.getByRole('button', { name: '在新页打开' }).click();
    await expect(page).toHaveURL(/\/term\//);
    await expect(page.locator('main h1').first()).toContainText('梯度');
  });
});

test.describe('随身问答助手（M9，m10156）', () => {
  test('Alt+Q 开窗提问：mock 回答流式落字、当前页上下文被带上', async ({ page }) => {
    await page.goto('/entry');
    // 悬浮球默认显示
    const ball = page.getByRole('button', { name: '打开学习助手' });
    await expect(ball.first()).toBeVisible({ timeout: 15000 });
    await page.keyboard.press('Alt+KeyQ');
    const dialog = page.getByRole('dialog', { name: '学习助手' });
    await expect(dialog).toBeVisible();
    // m11613 图四：右侧 ↓ 与 × 能力重合（都只是关窗/收起），只留 ×
    await expect(dialog.getByRole('button', { name: '收起学习助手' })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: '关闭学习助手' })).toHaveCount(1);

    const input = dialog.getByRole('textbox');
    await input.fill('这个词和相邻概念怎么区分？');
    await input.press('Enter');
    await expect(dialog.getByText(/（mock 回答）/)).toBeVisible({ timeout: 20000 });

    // Esc 关窗后球还在
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(ball.first()).toBeVisible();
  });
});


// ---------- M13 定向直达（m13067） ----------

/** 读 IndexedDB 里 nodes / edges 表的全部行（用于断言「不新增节点」「父边真的落库」）。 */
async function readIdbRows(page: Page, store: 'nodes' | 'edges'): Promise<Array<Record<string, unknown>>> {
  const rows = await page.evaluate(async (storeName) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('knowledge-nav');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return await new Promise<unknown[]>((resolve, reject) => {
      const tx = db.transaction([storeName], 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result as unknown[]);
      req.onerror = () => reject(req.error);
    });
  }, store);
  return rows as Array<Record<string, unknown>>;
}

/** 往 IndexedDB 塞一个方向根节点（做「归属方向」选项用），随后页面重载恢复。 */
async function seedDirectionNode(page: Page, nodeId: string, nodeLabel: string): Promise<void> {
  await page.evaluate(async ({ id, label }) => {
    const prov = { model: 'seed', promptVersion: 'seed', generatedAt: Date.now() };
    const node = {
      aliases: [],
      provenance: prov,
      id,
      canonicalKey: id,
      label,
      kind: 'direction',
      granularity: 0,
      parentIds: [],
    };
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('knowledge-nav');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['nodes'], 'readwrite');
      tx.objectStore('nodes').put(node);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }, { id: nodeId, label: nodeLabel });
}

/** 定向卡：输入 label → 等浮层 → Enter（选中第一条联想 / 新建项）→ 确认门出现（要求已在 /entry）。 */
async function fillTargetConfirm(page: Page, label: string): Promise<void> {
  const input = page.getByRole('combobox', { name: '定向直达：输入方向或知识点' });
  await expect(input).toBeVisible();
  await input.fill(label);
  const listbox = page.getByRole('listbox', { name: '定向直达联想' });
  await expect(listbox).toBeVisible();
  await input.press('Enter');
  await expect(page.getByRole('region', { name: '确认直接学：' + label })).toBeVisible();
}

/** 整页打开 /entry 后走定向卡（全新上下文用；已学过内容时整页打开会被「续学」带回内容页）。 */
async function openTargetConfirm(page: Page, label: string): Promise<void> {
  await page.goto('/entry');
  await fillTargetConfirm(page, label);
}

test.describe('定向直达（m13067）', () => {
  test('入口定向卡：输入新知识点 → 确认门 → 直达内容页并给出补测提示条', async ({ page }) => {
    await page.goto('/entry');
    const picker = page.locator('[data-target-picker]');
    await expect(picker).toBeVisible();
    await expect(picker.getByRole('heading', { name: '定向直达' })).toBeVisible();
    // m14443：定向直达在「第 1 步 · 选方向」下面，中间用一条「或」提示这是另一条路
    await expect(page.getByText('或', { exact: true })).toHaveCount(1);
    const step1Heading = await page.getByRole('heading', { name: '第 1 步 · 选方向' }).boundingBox();
    const pickerBox = await picker.boundingBox();
    expect(pickerBox!.y).toBeGreaterThan(step1Heading!.y);

    const input = page.getByRole('combobox', { name: '定向直达：输入方向或知识点' });
    await input.fill('梯度下降');
    const listbox = page.getByRole('listbox', { name: '定向直达联想' });
    await expect(listbox).toBeVisible();
    await expect(listbox.getByRole('option').filter({ hasText: '按新知识点学「梯度下降」' })).toBeVisible();

    await input.press('Enter');
    const confirm = page.getByRole('region', { name: '确认直接学：梯度下降' });
    await expect(confirm).toBeVisible();
    await expect(confirm.getByText('将新建知识点「梯度下降」')).toBeVisible();
    await expect(confirm.getByRole('button', { name: '直接开始学' })).toBeEnabled();

    await confirm.getByRole('button', { name: '直接开始学' }).click();
    await expect(page).toHaveURL(/\/node\/[^/]+\?via=direct$/);
    const notice = page.locator('[data-direct-notice]');
    await expect(notice).toBeVisible({ timeout: 20000 });
    await expect(notice).toContainText('定向直达');
    await expect(notice).toContainText('梯度下降');
    await expect(page.locator('main h1').first()).toContainText('梯度下降', { timeout: 20000 });
    // 补测入口就在提示条里
    await expect(notice.getByRole('button', { name: '补一次边界诊断' })).toBeVisible();
  });

  test('同一 label 再定向一次：确认门显示「已经学过」，知识树节点数不增加', async ({ page }) => {
    await openTargetConfirm(page, '梯度下降');
    await page.getByRole('region', { name: '确认直接学：梯度下降' }).getByRole('button', { name: '直接开始学' }).click();
    await expect(page).toHaveURL(/\/node\/[^/]+\?via=direct$/);
    await expect(page.locator('[data-direct-notice]')).toBeVisible({ timeout: 20000 });
    await expect.poll(async () => (await readIdbRows(page, 'nodes')).length).toBeGreaterThanOrEqual(1);
    const before = (await readIdbRows(page, 'nodes')).length;

    // 回入口：走顶栏「入口」客户端跳转（整页打开 /entry 会被续学逻辑带回上次节点）
    await page.getByRole('link', { name: '入口', exact: true }).click();
    await expect(page).toHaveURL(/\/entry$/);
    await fillTargetConfirm(page, '梯度下降');
    const confirm = page.getByRole('region', { name: '确认直接学：梯度下降' });
    await expect(confirm.getByText('已经学过这个知识点')).toBeVisible();
    await expect(confirm.getByText('将新建知识点')).toHaveCount(0);
    await confirm.getByRole('button', { name: '直接开始学' }).click();
    await expect(page).toHaveURL(/\/node\/[^/]+\?via=direct$/);
    await expect(page.locator('[data-direct-notice]')).toBeVisible({ timeout: 20000 });
    expect((await readIdbRows(page, 'nodes')).length).toBe(before);
  });

  test('选归属方向「机器学习」：知识树里是新节点挂在它下面（父边连通）', async ({ page }) => {
    await page.goto('/entry');
    await seedDirectionNode(page, 'ml-root', '机器学习');
    await page.reload();

    await openTargetConfirm(page, '梯度下降');
    const confirm = page.getByRole('region', { name: '确认直接学：梯度下降' });
    const parentSelect = page.locator('#target-parent-select');
    await expect(parentSelect.locator('option', { hasText: '机器学习' })).toHaveCount(1);
    await parentSelect.selectOption({ label: '机器学习' });
    await expect(parentSelect).toHaveValue('ml-root');
    await confirm.getByRole('button', { name: '直接开始学' }).click();
    await expect(page).toHaveURL(/\/node\/[^/]+\?via=direct$/);
    await expect(page.locator('[data-direct-notice]')).toBeVisible({ timeout: 20000 });

    // 落库：梯度下降 parentIds 含 ml-root，且有一条 type=parent 的边
    await expect.poll(async () => {
      const nodes = await readIdbRows(page, 'nodes');
      const grad = nodes.find((n) => n.label === '梯度下降');
      return Array.isArray(grad?.parentIds) && (grad?.parentIds as string[]).includes('ml-root') ? 1 : 0;
    }).toBe(1);
    const gradId = String((await readIdbRows(page, 'nodes')).find((n) => n.label === '梯度下降')?.id);
    await expect.poll(async () => {
      const edges = await readIdbRows(page, 'edges');
      return edges.filter((e) => e.type === 'parent' && e.from === 'ml-root' && e.to === gradId).length;
    }).toBeGreaterThanOrEqual(1);

    await page.getByRole('link', { name: '知识树' }).click();
    await expect(page.locator('.react-flow__node').filter({ hasText: '梯度下降' }).first()).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.react-flow__node').filter({ hasText: '机器学习' }).first()).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.react-flow__edge').first()).toBeVisible({ timeout: 15000 });
  });

  test('向导第 1 步选方向 → footer「直接学这个方向」→ 直达内容页（不经过 /quiz）', async ({ page }) => {
    const visited: string[] = [];
    page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) visited.push(frame.url()); });

    await page.goto('/entry');
    await page.getByRole('button', { name: '计算机', exact: true }).click();
    await page.getByRole('button', { name: '确认选这个方向' }).click();
    const directButton = page.getByRole('button', { name: '直接学这个方向' });
    await expect(directButton).toBeVisible();
    await directButton.click();

    const confirm = page.getByRole('region', { name: '确认直接学：计算机' });
    await expect(confirm).toBeVisible();
    await expect(confirm.getByText('将新建方向「计算机」')).toBeVisible();
    await confirm.getByRole('button', { name: '直接开始学' }).click();
    await expect(page).toHaveURL(/\/node\/[^/]+\?via=direct$/);
    await expect(page.locator('[data-direct-notice]')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('main h1').first()).toContainText('计算机', { timeout: 20000 });
    expect(visited.some((url) => url.includes('/quiz'))).toBe(false);
  });

  test('「先诊断边界」→ /quiz?…entry=direct，基准方向正确', async ({ page }) => {
    await openTargetConfirm(page, '梯度下降');
    await page.getByRole('region', { name: '确认直接学：梯度下降' }).getByRole('button', { name: '先诊断边界' }).click();
    await expect(page).toHaveURL(/\/quiz\?/);
    const url = new URL(page.url());
    expect(url.searchParams.get('direction')).toBe('梯度下降');
    expect(url.searchParams.get('entry')).toBe('direct');
    expect(url.searchParams.get('path')).toBe('梯度下降');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('自适应小测量');
    await expect(page.getByText('直选路径').first()).toBeVisible();
    await expect(page.getByText('方向「梯度下降」')).toBeVisible();
  });

  test('设置关掉「入口显示定向直达」：定向卡与 footer 按钮消失，A/B 向导仍走得通', async ({ page }) => {
    await gotoSettingsTab(page, 'learn');
    const toggle = page.getByRole('switch', { name: '入口显示定向直达' });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');

    await page.goto('/entry');
    await expect(page.locator('[data-target-picker]')).toHaveCount(0);
    await page.getByRole('button', { name: '计算机', exact: true }).click();
    await page.getByRole('button', { name: '确认选这个方向' }).click();
    await expect(page.getByRole('button', { name: '直接学这个方向' })).toHaveCount(0);
    await page.getByRole('button', { name: /下一步/ }).click();
    await expect(page.getByText('基准方向：')).toBeVisible();
    await expect(page.getByRole('button', { name: '跳过自述，直接小测' })).toBeVisible();
    await expect(page.getByRole('button', { name: '进入自述确认' })).toBeVisible();
  });

  test('键盘：/ 聚焦、Esc 关浮层、ArrowDown + Enter 选中新建项', async ({ page }) => {
    await page.goto('/entry');
    const input = page.getByRole('combobox', { name: '定向直达：输入方向或知识点' });
    // 等入口页 chunk 挂载完（← / 的监听在 TargetPicker 挂载后才生效）
    await expect(input).toBeVisible();
    await page.keyboard.press('/');
    await expect(input).toBeFocused();

    await input.fill('计算');
    const listbox = page.getByRole('listbox', { name: '定向直达联想' });
    await expect(listbox).toBeVisible();
    // 方向池命中「计算机」「统计学」（都含「计」）+ 新建「计算」；新建项永远排最后
    await expect(listbox.getByRole('option')).toHaveCount(3);
    const newOption = listbox.getByRole('option').filter({ hasText: '按新知识点学「计算」' });
    await expect(newOption).toBeVisible();
    const newIndex = (await listbox.getByRole('option').allInnerTexts()).findIndex((text) => text.includes('按新知识点学「计算」'));
    expect(newIndex).toBe(2);

    // Esc 只关浮层，不导航、不丢输入
    await page.keyboard.press('Escape');
    await expect(listbox).toHaveCount(0);
    await expect(page).toHaveURL(/\/entry$/);
    await expect(input).toHaveValue('计算');

    // ArrowDown 逐条把高亮移到新建项 → Enter 选中进确认门
    for (let i = 0; i < newIndex; i += 1) await input.press('ArrowDown');
    await expect(listbox).toBeVisible();
    await expect(input).toHaveAttribute('aria-activedescendant', new RegExp('-opt-' + newIndex + '$'));
    await input.press('Enter');
    const confirm = page.getByRole('region', { name: '确认直接学：计算' });
    await expect(confirm).toBeVisible();
    await expect(confirm.getByText('将新建知识点「计算」')).toBeVisible();
  });
});
