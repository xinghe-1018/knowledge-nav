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

/** 悬浮窗可缩放（M12.1）：最小尺寸，保证标题栏按钮、tab 与 footer 不被挤坏。 */
export const MIN_FLOATING_WIDTH = 320;
export const MIN_FLOATING_HEIGHT = 240;
/** 键盘调尺寸的步长（Shift 加大）。 */
export const FLOATING_RESIZE_STEP = 16;
/** 尺寸记忆的 localStorage 前缀（按窗种类分开：术语/知识点详情窗共用一个，助手窗一个）。 */
export const FLOATING_SIZE_STORAGE_PREFIX = 'kn:float-size:';

export interface Size {
  width: number;
  height: number;
}

/** 把尺寸夹进 [最小尺寸, 视口]:窗口不能比视口还大，也不能小到内容挤坏。 */
export function clampSize(
  size: Size,
  viewport: Viewport,
  min: Size = { width: MIN_FLOATING_WIDTH, height: MIN_FLOATING_HEIGHT },
  margin = FLOATING_MARGIN,
): Size {
  const maxWidth = Math.max(min.width, viewport.width - margin * 2);
  const maxHeight = Math.max(min.height, viewport.height - margin * 2);
  return {
    width: Math.round(Math.min(Math.max(min.width, size.width), maxWidth)),
    height: Math.round(Math.min(Math.max(min.height, size.height), maxHeight)),
  };
}

/**
 * 拖右下角缩放：左上角不动，只改宽高，再夹进视口。
 * 抽成纯函数是为了让 vitest（node 环境、无 DOM）能直接测边界。
 */
export function resizeRect(
  rect: Rect,
  delta: Size,
  viewport: Viewport,
  min: Size = { width: MIN_FLOATING_WIDTH, height: MIN_FLOATING_HEIGHT },
): Rect {
  // 尺寸先夹到视口上限，再由 clampRect 把窗口整体挪回界内：贴右/下边的窗口拖大时
  // 会往左上让，而不是长到一半就卡住（那样靠右开的窗几乎放大不了）。
  const size = clampSize({ width: rect.width + delta.width, height: rect.height + delta.height }, viewport, min);
  return clampRect({ ...rect, ...size }, viewport);
}

/** 读上次记住的尺寸；没有 / 解析失败 / 非浏览器环境都返回 null（首开用调用方给的默认值）。 */
export function readStoredSize(key: string): Size | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(FLOATING_SIZE_STORAGE_PREFIX + key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { width, height } = parsed as Partial<Size>;
    if (typeof width !== 'number' || typeof height !== 'number') return null;
    if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
    return { width, height };
  } catch {
    return null;
  }
}

/** 记下尺寸（localStorage 不可用时静默放弃：尺寸只是偏好，不该影响开窗）。 */
export function writeStoredSize(key: string, size: Size): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(FLOATING_SIZE_STORAGE_PREFIX + key, JSON.stringify(size));
  } catch {
    // 隐私模式 / 配额满：忽略
  }
}
