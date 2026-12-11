/**
 * 悬浮窗 / 右键菜单的纯几何与栈管理（M8.1，OUTLINE-NEXT §4 M8.1）。
 * 抽成纯函数：vitest environment=node，没有 DOM 也能测 clamp 与栈上限。
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Viewport {
  width: number;
  height: number;
}

/** 窗口离视口边缘的最小留白（拖到边上也要留 8px，鼠标才抓得回来）。 */
export const FLOATING_MARGIN = 8;
/** 新窗口缺省位置：距右下 24px。 */
export const FLOATING_INSET = 24;
/** 同屏最多 3 个悬浮窗（M9 助手窗占一个名额），超出关最旧。 */
export const MAX_FLOATING_WINDOWS = 3;

/** 把矩形夹进视口：先保证尺寸不超过视口，再夹坐标。 */
export function clampRect(rect: Rect, viewport: Viewport, margin = FLOATING_MARGIN): Rect {
  const width = Math.max(0, Math.min(rect.width, viewport.width - margin * 2));
  const height = Math.max(0, Math.min(rect.height, viewport.height - margin * 2));
  const x = Math.max(margin, Math.min(rect.x, viewport.width - width - margin));
  const y = Math.max(margin, Math.min(rect.y, viewport.height - height - margin));
  return { x, y, width, height };
}

/** 缺省位置：视口右下角，距边 24px（再夹一次，小屏也不出界）。 */
export function initialRect(width: number, height: number, viewport: Viewport, inset = FLOATING_INSET): Rect {
  return clampRect(
    { x: viewport.width - width - inset, y: viewport.height - height - inset, width, height },
    viewport,
  );
}

/**
 * 右键菜单的摆放：缺省在鼠标点右下方；贴到视口边缘就往上/往左翻，
 * 保证整张菜单可见（宽 220 / 每项 36 由菜单自己算好传进来）。
 */
export function menuPosition(
  x: number,
  y: number,
  width: number,
  height: number,
  viewport: Viewport,
  margin = FLOATING_MARGIN,
): { x: number; y: number } {
  const left = x + width + margin > viewport.width ? x - width : x;
  const top = y + height + margin > viewport.height ? y - height : y;
  return {
    x: Math.max(margin, Math.min(left, viewport.width - width - margin)),
    y: Math.max(margin, Math.min(top, viewport.height - height - margin)),
  };
}

/** 窗口栈上限：保留最新打开的至多 max 个（旧的被挤出去 = 自动关闭最旧）。 */
export function capWindows<T>(list: T[], max = MAX_FLOATING_WINDOWS): T[] {
  return list.length > max ? list.slice(list.length - max) : list;
}
