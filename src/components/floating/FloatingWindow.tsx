import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from '../ui/Icon';
import {
  clampRect,
  clampSize,
  initialRect,
  MIN_FLOATING_HEIGHT,
  MIN_FLOATING_WIDTH,
  FLOATING_RESIZE_STEP,
  readStoredSize,
  resizeRect,
  writeStoredSize,
  type Rect,
} from './geometry';

/**
 * 通用悬浮窗（M8.1，OUTLINE-NEXT §4 M8.1）：**不压视图栈**、非模态、可拖、Esc 关最上层。
 * M9 的随身问答窗也复用它，所以这里不做业务逻辑，只负责壳与交互。
 *
 * M12.1：右下角可拖拽缩放（键盘方向键也能调、双击恢复默认），尺寸按 sizeKey 记进 localStorage；
 * 窗口下缘的硬投影已去掉（用户 m12310：两个悬浮窗下面那条影子）。
 */

export interface FloatingWindowProps {
  title: string;
  /** 标题下一行小字（来源说明，如「术语详细 · T8」）。别写介绍性长文案。 */
  subtitle?: string;
  /** 无障碍名（缺省用 title）：术语窗用「术语：X」，让读屏与 e2e 能区分标题与正文。 */
  ariaLabel?: string;
  icon?: IconName;
  onClose: () => void;
  onMinimize?: () => void;
  initialRect?: { x: number; y: number };
  width?: number;
  height?: number;
  zIndex?: number;
  footer?: ReactNode;
  /** 标题栏与正文之间的附加条（术语窗的「简介 / 详解」tab 放这里，不随正文滚走）。 */
  headerExtra?: ReactNode;
  busy?: boolean;
  /** 是否允许拖右下角缩放（默认允许；两个悬浮窗都要）。 */
  resizable?: boolean;
  /** 记住尺寸的键（如 'detail' / 'assistant'）。不传则不跨开窗记忆。 */
  sizeKey?: string;
  /** 窗口正在退场：保留原位置的最后一帧，等退出动效走完再卸载。 */
  closing?: boolean;
  minWidth?: number;
  minHeight?: number;
  children: ReactNode;
}

/** 打开顺序栈：Esc 只关最上层那个窗（多个窗同时开着时不会一次全关）。 */
const openOrder: symbol[] = [];

export function FloatingWindow({
  title,
  subtitle,
  ariaLabel,
  icon = 'layers',
  onClose,
  onMinimize,
  initialRect: initial,
  width = 420,
  height = 520,
  zIndex = 45,
  footer,
  headerExtra,
  busy = false,
  resizable = true,
  sizeKey,
  closing = false,
  minWidth = MIN_FLOATING_WIDTH,
  minHeight = MIN_FLOATING_HEIGHT,
  children,
}: FloatingWindowProps) {
  const idRef = useRef<symbol>(Symbol('floating-window'));
  const panelRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number; dx: number; dy: number } | null>(null);
  const resizeRef = useRef<{ pointerId: number; startX: number; startY: number; width: number; height: number } | null>(null);
  const rectRef = useRef<Rect | null>(null);
  const minSize = { width: minWidth, height: minHeight };

  const [rect, setRect] = useState<Rect>(() => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const stored = sizeKey ? readStoredSize(sizeKey) : null;
    const size = clampSize(
      { width: stored?.width ?? width, height: stored?.height ?? height },
      viewport,
      minSize,
    );
    const base = initial ? { ...initial, ...size } : initialRect(size.width, size.height, viewport);
    return clampRect(base, viewport);
  });
  const [dragging, setDragging] = useState(false);
  const [resizing, setResizing] = useState(false);

  // 尺寸一变就记住（键盘调整也走这里）；存储不可用时 writeStoredSize 自己吞掉异常
  useEffect(() => {
    rectRef.current = rect;
    if (sizeKey) writeStoredSize(sizeKey, { width: rect.width, height: rect.height });
  }, [rect, sizeKey]);

  // 打开顺序登记 + 卸载时把焦点还给触发元素
  useEffect(() => {
    const id = idRef.current;
    openOrder.push(id);
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    const first = panel?.querySelector<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    (first ?? panel)?.focus({ preventScroll: true });
    return () => {
      const index = openOrder.indexOf(id);
      if (index >= 0) openOrder.splice(index, 1);
      previous?.focus({ preventScroll: true });
    };
  }, []);

  // Esc 只关最上层；窗口移动/缩小后重新夹一次
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (openOrder[openOrder.length - 1] !== idRef.current) return;
      event.stopPropagation();
      onClose();
    };
    const onWindowResize = () => setRect((current) => clampRect(current, { width: window.innerWidth, height: window.innerHeight }));
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onWindowResize);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onWindowResize);
    };
  }, [onClose]);

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    // 标题栏上的按钮（关闭/最小化）不触发拖动
    if (target.closest('button')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { pointerId: event.pointerId, dx: event.clientX - rect.x, dy: event.clientY - rect.y };
    setDragging(true);
  }, [rect.x, rect.y]);

  const onPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    setRect(clampRect(
      { x: event.clientX - drag.dx, y: event.clientY - drag.dy, width: rect.width, height: rect.height },
      { width: window.innerWidth, height: window.innerHeight },
    ));
  }, [rect.width, rect.height]);

  const endDrag = useCallback(() => {
    dragRef.current = null;
    setDragging(false);
  }, []);

  // ── 右下角缩放（M12.1）───────────────────────────────────────────────
  const onResizePointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      width: rect.width,
      height: rect.height,
    };
    setResizing(true);
  }, [rect.height, rect.width]);

  const onResizePointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const resize = resizeRef.current;
    if (resize === null || resize.pointerId !== event.pointerId) return;
    const delta = { width: event.clientX - resize.startX, height: event.clientY - resize.startY };
    // 用「按下时的尺寸 + 累计位移」算，绝不在已经变大的 rect 上再加 delta（会指数放大）
    setRect((current) => resizeRect(
      { ...current, width: resize.width, height: resize.height },
      delta,
      { width: window.innerWidth, height: window.innerHeight },
      minSize,
    ));
  }, [minSize.height, minSize.width]);

  const endResize = useCallback(() => {
    resizeRef.current = null;
    setResizing(false);
  }, []);

  const resetSize = useCallback(() => {
    setRect((current) => clampRect(
      { ...current, ...clampSize({ width, height }, { width: window.innerWidth, height: window.innerHeight }, minSize) },
      { width: window.innerWidth, height: window.innerHeight },
    ));
  }, [height, minSize.height, minSize.width, width]);

  const onResizeKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? FLOATING_RESIZE_STEP * 3 : FLOATING_RESIZE_STEP;
    const delta = { width: 0, height: 0 };
    if (event.key === 'ArrowRight') delta.width = step;
    else if (event.key === 'ArrowLeft') delta.width = -step;
    else if (event.key === 'ArrowDown') delta.height = step;
    else if (event.key === 'ArrowUp') delta.height = -step;
    else if (event.key === 'Home') {
      event.preventDefault();
      event.stopPropagation();
      resetSize();
      return;
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    setRect((current) => resizeRect(current, delta, { width: window.innerWidth, height: window.innerHeight }, minSize));
  }, [minSize.height, minSize.width, resetSize]);

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="false"
      aria-label={ariaLabel ?? title}
      data-floating-window={title}
      tabIndex={-1}
      className={[
        'kn-popover fixed flex flex-col overflow-hidden rounded-lg border-2 border-ink/85 bg-surface',
        dragging || resizing ? 'select-none' : '',
      ].join(' ')}
      data-state={closing ? 'closing' : 'open'}
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height, zIndex, transformOrigin: '50% 40%' }}
    >
      <div
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        className={['flex shrink-0 items-center gap-2 border-b border-line bg-sunken px-3 py-2', dragging ? 'cursor-grabbing' : 'cursor-grab'].join(' ')}
      >
        <Icon name={icon} size={15} className="shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-ink">{title}</p>
          {subtitle ? <p className="truncate text-[11px] text-muted">{subtitle}</p> : null}
        </div>
        {busy ? <Icon name="loader" size={14} className="animate-spin shrink-0 text-muted" /> : null}
        {onMinimize ? (
          <button
            type="button"
            onClick={onMinimize}
            aria-label={'收起' + title}
            className="rounded p-1 text-muted transition-colors hover:bg-surface hover:text-ink"
          >
            <Icon name="arrow-down" size={15} />
          </button>
        ) : null}
        <button
          type="button"
          onClick={onClose}
          aria-label={'关闭' + title}
          title="收起窗口，内容还在（Esc 也能关）"
          className="rounded p-1 text-muted transition-colors hover:bg-surface hover:text-ink"
        >
          <Icon name="x" size={15} />
        </button>
      </div>
      {headerExtra ? <div className="shrink-0 border-b border-line bg-surface px-3 py-1.5">{headerExtra}</div> : null}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{children}</div>
      {footer ? (
        <div className={['shrink-0 border-t border-line bg-surface px-3 py-2', resizable ? 'pr-6' : ''].join(' ')}>{footer}</div>
      ) : null}
      {resizable ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整窗口大小"
          title="拖动放大缩小（方向键也能调，双击恢复默认）"
          tabIndex={0}
          data-floating-resize
          onPointerDown={onResizePointerDown}
          onPointerMove={onResizePointerMove}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          onDoubleClick={resetSize}
          onKeyDown={onResizeKeyDown}
          className="absolute bottom-0 right-0 z-10 flex h-5 w-5 cursor-nwse-resize touch-none items-end justify-end rounded-br-[6px] p-1 text-muted transition-colors hover:bg-sunken hover:text-ink focus-visible:bg-sunken focus-visible:text-ink focus-visible:outline-none"
        >
          <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <path d="M10 3.2 3.2 10M10 6.8 6.8 10" />
          </svg>
        </div>
      ) : null}
    </div>,
    document.body,
  );
}
