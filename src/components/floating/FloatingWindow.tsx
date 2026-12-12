import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from '../ui/Icon';
import { clampRect, initialRect, type Rect } from './geometry';

/**
 * 通用悬浮窗（M8.1，OUTLINE-NEXT §4 M8.1）：**不压视图栈**、非模态、可拖、Esc 关最上层。
 * M9 的随身问答窗也复用它，所以这里不做业务逻辑，只负责壳与交互。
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
  children,
}: FloatingWindowProps) {
  const idRef = useRef<symbol>(Symbol('floating-window'));
  const panelRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number; dx: number; dy: number } | null>(null);
  const [rect, setRect] = useState<Rect>(() => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const base = initial
      ? { ...initial, width, height }
      : initialRect(width, height, viewport);
    return clampRect(base, viewport);
  });
  const [dragging, setDragging] = useState(false);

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
    const onResize = () => setRect((current) => clampRect(current, { width: window.innerWidth, height: window.innerHeight }));
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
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

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="false"
      aria-label={ariaLabel ?? title}
      data-floating-window={title}
      tabIndex={-1}
      className={[
        'anim-pop-sm fixed flex flex-col overflow-hidden rounded-lg border-2 border-ink/85 bg-surface shadow-pop',
        dragging ? 'select-none' : '',
      ].join(' ')}
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height, zIndex }}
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
      {footer ? <div className="shrink-0 border-t border-line bg-surface px-3 py-2">{footer}</div> : null}
    </div>,
    document.body,
  );
}
