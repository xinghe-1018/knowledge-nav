import { describe, expect, it } from 'vitest';
import {
  capWindows,
  clampRect,
  clampSize,
  initialRect,
  MAX_FLOATING_WINDOWS,
  menuPosition,
  readStoredSize,
  resizeRect,
  writeStoredSize,
} from '@/components/floating/geometry';

describe('clampRect（M8.1 悬浮窗几何）', () => {
  const viewport = { width: 1200, height: 800 };

  it('界内坐标原样返回', () => {
    expect(clampRect({ x: 100, y: 120, width: 420, height: 520 }, viewport)).toEqual({ x: 100, y: 120, width: 420, height: 520 });
  });

  it('右下出界会被拉回并留 8px 边', () => {
    const rect = clampRect({ x: 1100, y: 700, width: 420, height: 520 }, viewport);
    expect(rect.x).toBe(viewport.width - 420 - 8);
    expect(rect.y).toBe(viewport.height - 520 - 8);
  });

  it('负坐标被夹到 8px', () => {
    const rect = clampRect({ x: -50, y: -90, width: 420, height: 520 }, viewport);
    expect(rect.x).toBe(8);
    expect(rect.y).toBe(8);
  });

  it('窗口比视口大时尺寸收缩到视口内', () => {
    const rect = clampRect({ x: 0, y: 0, width: 2000, height: 1600 }, { width: 600, height: 400 });
    expect(rect.width).toBe(600 - 16);
    expect(rect.height).toBe(400 - 16);
    expect(rect.x).toBe(8);
    expect(rect.y).toBe(8);
  });
});

describe('initialRect', () => {
  it('缺省落在右下角、距边 24px，且不出界', () => {
    const rect = initialRect(420, 520, { width: 1440, height: 900 });
    expect(rect).toEqual({ x: 1440 - 420 - 24, y: 900 - 520 - 24, width: 420, height: 520 });
  });

  it('小视口也不会跑到负数', () => {
    const rect = initialRect(420, 520, { width: 380, height: 420 });
    expect(rect.x).toBeGreaterThanOrEqual(8);
    expect(rect.y).toBeGreaterThanOrEqual(8);
  });
});

describe('menuPosition（右键菜单贴边翻转）', () => {
  const viewport = { width: 1200, height: 800 };

  it('空间够就在点右下方', () => {
    expect(menuPosition(100, 100, 220, 160, viewport)).toEqual({ x: 100, y: 100 });
  });

  it('右边缘不够宽时往左翻', () => {
    const pos = menuPosition(1100, 100, 220, 160, viewport);
    expect(pos.x).toBe(1100 - 220);
  });

  it('下边缘不够高时往上翻，且整体留在视口内', () => {
    const pos = menuPosition(100, 780, 220, 160, viewport);
    expect(pos.y).toBe(780 - 160);
    expect(pos.y).toBeGreaterThanOrEqual(8);
  });

  it('超小视口也保证坐标非负', () => {
    const pos = menuPosition(10, 10, 220, 160, { width: 200, height: 150 });
    expect(pos.x).toBeGreaterThanOrEqual(8);
    expect(pos.y).toBeGreaterThanOrEqual(8);
  });
});

describe('capWindows（最多 3 个窗，超出关最旧）', () => {
  it('不超过上限时原样返回', () => {
    expect(capWindows(['a', 'b'])).toEqual(['a', 'b']);
  });

  it('超过上限时保留最新的 3 个', () => {
    expect(capWindows(['a', 'b', 'c', 'd', 'e'])).toEqual(['c', 'd', 'e']);
  });

  it('上限常量是 3', () => {
    expect(MAX_FLOATING_WINDOWS).toBe(3);
  });
});

describe('clampSize / resizeRect（M12.1 悬浮窗缩放）', () => {
  const viewport = { width: 1200, height: 800 };

  it('放大：左上角不动，宽高一起变大（尺寸只由按下时尺寸 + 累计位移算）', () => {
    const rect = resizeRect({ x: 100, y: 120, width: 420, height: 520 }, { width: 120, height: 60 }, viewport);
    expect(rect).toEqual({ x: 100, y: 120, width: 540, height: 580 });
  });

  it('不会缩到最小尺寸以下', () => {
    const rect = resizeRect({ x: 100, y: 120, width: 420, height: 520 }, { width: -999, height: -999 }, viewport);
    expect(rect).toEqual({ x: 100, y: 120, width: 320, height: 240 });
  });

  it('拖到视口之外时宽度封顶（留 8px 边），且窗口被整体挪回界内', () => {
    const rect = resizeRect({ x: 900, y: 500, width: 420, height: 520 }, { width: 900, height: 900 }, viewport);
    expect(rect.width).toBe(1200 - 16);
    expect(rect.height).toBe(800 - 16);
    expect(rect.x).toBe(8);
    expect(rect.y).toBe(8);
  });

  it('贴右下角的窗口也能放大（窗口往左上让，不卡在最小宽度）', () => {
    const rect = resizeRect({ x: 1100, y: 760, width: 320, height: 240 }, { width: 200, height: 100 }, viewport);
    expect(rect.width).toBe(520);
    expect(rect.height).toBe(340);
    expect(rect.x).toBe(1200 - 520 - 8);
    expect(rect.y).toBe(800 - 340 - 8);
  });

  it('clampSize 在小视口下取视口上限而不是最小尺寸', () => {
    const size = clampSize({ width: 900, height: 900 }, { width: 500, height: 400 });
    expect(size).toEqual({ width: 500 - 16, height: 400 - 16 });
  });
});

describe('悬浮窗尺寸记忆（localStorage 不可用时静默降级）', () => {
  it('node 环境（没有 window）读返回 null、写不抛错', () => {
    expect(readStoredSize('detail')).toBeNull();
    expect(() => writeStoredSize('detail', { width: 500, height: 600 })).not.toThrow();
  });
});
