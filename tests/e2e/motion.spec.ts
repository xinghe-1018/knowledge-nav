import { expect, test } from '@playwright/test';

/**
 * 动效语言：只验证可观测的时序契约，不锁死像素或具体关键帧实现。
 * - 弹出物出现 → 退出 → 中途重开，使用同一 DOM 且退出只占 120ms；
 * - 路由只淡入，不改 transform（避免 fixed 弹层重新以 main 为包含块）；
 * - 系统减少动态时，JS 计时与 CSS 动画同时降级，且切换立刻生效。
 */

const POPOVER = '[role="dialog"][aria-label="学者等级进度"]';
const TRIGGER = 'button[title^="学者等级"]';

test.describe('统一动效语言', () => {
  test('共享时长 token；弹出层可中途反转且不重挂载，关闭保留短暂退场', async ({ page }) => {
    await page.goto('/entry');

    const tokens = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return ['fast', 'base', 'slow', 'exit'].map((name) => {
        const raw = style.getPropertyValue('--motion-' + name).trim();
        // Lightning CSS minifies 120ms to .12s; compare the physical duration.
        return raw.endsWith('ms') ? parseFloat(raw) : parseFloat(raw) * 1000;
      });
    });
    expect(tokens).toEqual([120, 180, 240, 120]);

    await page.locator(TRIGGER).click();
    const pop = page.locator(POPOVER);
    await expect(pop).toHaveAttribute('data-state', 'open');
    await expect(pop).toHaveCSS('animation-name', 'kn-pop');
    await expect(pop).toHaveCSS('animation-duration', '0.18s');

    // 进度条用合成层 transform 伸缩，不再每帧改 width。
    const bar = pop.locator('.xp-fill');
    const barStyle = await bar.evaluate((el) => {
      const style = getComputedStyle(el);
      return { transitionProperty: style.transitionProperty, transform: style.transform, inlineWidth: (el as HTMLElement).style.width };
    });
    expect(barStyle.transitionProperty).toContain('transform');
    expect(barStyle.transform).not.toBe('none');
    expect(barStyle.inlineWidth).toBe('');
    await pop.evaluate((el) => { (el as HTMLElement).dataset.motionProbe = 'same-node'; });

    // 打开 → 关闭（在 120ms 的退出窗口中看到 closing）→ 立刻再次打开。
    // 全部在同一帧序列里，避免 Playwright 下一次操作自身的延迟越过退出窗口。
    const during = await page.evaluate(async () => {
      const button = document.querySelector<HTMLButtonElement>('button[title^="学者等级"]');
      if (button === null) throw new Error('missing player badge');
      const dialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="学者等级进度"]');
      const frames = async (count: number): Promise<void> => {
        for (let index = 0; index < count; index += 1) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        }
      };
      const snapshot = (el: HTMLElement | null) => {
        if (el === null) return null;
        const style = getComputedStyle(el);
        return { state: el.dataset.state, animationName: style.animationName, animationDuration: style.animationDuration, probe: el.dataset.motionProbe };
      };
      button.click();
      await frames(2);
      const closing = snapshot(dialog());
      button.click();
      await frames(2);
      const reopened = snapshot(dialog());
      return { closing, reopened };
    });

    expect(during.closing).toEqual({ state: 'closing', animationName: 'kn-pop-out', animationDuration: '0.12s', probe: 'same-node' });
    expect(during.reopened).toEqual({ state: 'open', animationName: 'kn-pop', animationDuration: '0.18s', probe: 'same-node' });
    await page.waitForTimeout(220);
    await expect(pop).toBeVisible();
    await page.locator(TRIGGER).click();
    await expect(pop).toHaveCount(0, { timeout: 1000 });
  });

  test('路由只做 180ms 透明度淡入；减少动态时 JS 与 CSS 都跳过，切换立即生效', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/entry');

    await page.evaluate(() => {
      const probe = window as Window & { __knMotionCalls?: Array<{ target: string; duration: unknown; keyframes: unknown }> };
      probe.__knMotionCalls = [];
      const original = Element.prototype.animate;
      Element.prototype.animate = function (
        this: Element,
        keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
        options?: number | KeyframeAnimationOptions,
      ): Animation {
        probe.__knMotionCalls!.push({
          target: this.tagName,
          duration: typeof options === 'number' ? options : options?.duration,
          keyframes,
        });
        return original.call(this, keyframes, options);
      } as typeof original;
    });

    await page.locator('header nav a[href="/terms"]').click();
    await expect(page).toHaveURL(/\/terms$/);
    await expect.poll(async () => page.evaluate(() => (window as Window & { __knMotionCalls?: unknown[] }).__knMotionCalls?.length ?? 0)).toBeGreaterThan(0);
    const routeCalls = await page.evaluate(() => (window as Window & { __knMotionCalls?: Array<{ target: string; duration: unknown; keyframes: unknown }> }).__knMotionCalls ?? []);
    const mainFade = routeCalls.find((call) => call.target === 'MAIN');
    expect(mainFade?.duration).toBe(180);
    expect(JSON.stringify(mainFade?.keyframes)).not.toContain('transform');
    expect(JSON.stringify(mainFade?.keyframes)).toContain('opacity');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(async () => page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
    await page.waitForTimeout(50);
    await page.evaluate(() => { (window as Window & { __knMotionCalls?: unknown[] }).__knMotionCalls = []; });
    await page.locator('header nav a[href="/bookmarks"]').click();
    await expect(page).toHaveURL(/\/bookmarks$/);
    await page.waitForTimeout(250);
    const reducedCalls = await page.evaluate(() => (window as Window & { __knMotionCalls?: Array<{ target: string }> }).__knMotionCalls ?? []);
    expect(reducedCalls.filter((call) => call.target === 'MAIN')).toHaveLength(0);

    // 全局降级把关键帧压到 0.01ms；只允许加载中的 spinner / pulse 继续表达实时状态。
    const longMotion = await page.evaluate(() => {
      const toSeconds = (duration: string): number => Math.max(...duration.split(',').map((part) => {
        const trimmed = part.trim();
        return trimmed.endsWith('ms') ? parseFloat(trimmed) / 1000 : parseFloat(trimmed);
      }));
      const offenders: Array<{ tag: string; property: string; name: string; duration: string }> = [];
      for (const el of document.querySelectorAll<HTMLElement>('*')) {
        const style = getComputedStyle(el);
        if (style.animationName !== 'none' && !el.classList.contains('animate-spin') && toSeconds(style.animationDuration) > 0.001) {
          offenders.push({ tag: el.tagName, property: 'animation', name: style.animationName, duration: style.animationDuration });
        }
        if (toSeconds(style.transitionDuration) > 0.001) {
          offenders.push({ tag: el.tagName, property: 'transition', name: style.transitionProperty, duration: style.transitionDuration });
        }
      }
      return offenders.slice(0, 20);
    });
    expect(longMotion).toEqual([]);

    // 减少动态时弹出层没有任何可视退场延迟：关闭后两帧内已卸载。
    await page.locator(TRIGGER).click();
    const pop = page.locator(POPOVER);
    await expect(pop).toBeVisible();
    const reducedDuration = await pop.evaluate((el) => getComputedStyle(el).animationDuration);
    expect(parseFloat(reducedDuration)).toBeLessThanOrEqual(0.001);
    const stillMounted = await page.evaluate(async () => {
      const button = document.querySelector<HTMLButtonElement>('button[title^="学者等级"]');
      if (button === null) throw new Error('missing player badge');
      button.click();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      return document.querySelector('[role="dialog"][aria-label="学者等级进度"]') !== null;
    });
    expect(stillMounted).toBe(false);
  });
});
