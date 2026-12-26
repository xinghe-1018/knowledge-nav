/**
 * 右下角悬浮球（M9，OUTLINE-NEXT §4.1）。
 *
 * 56px 圆形贴纸（窄屏 48px），2px 墨边 + 硬投影；可拖、位置记 localStorage、clamp 在视口内。
 * 未读 = 琥珀小点（窗关着时收到新回答）；流式中 = 青绿呼吸点（最小化后也能看出还在回答）。
 * 点击切换问答窗；键盘 Tab 聚焦 + Enter/Space 打开（button 原生行为），aria-expanded 同步状态。
 * z-index 44：低于助手窗 45、高于正文与顶栏 30（§5.2）。
 */
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { useEffect, useRef, useState } from 'react';
import { FLOATING_MARGIN, clampRect } from '@/components/floating/geometry';
import { Icon } from '@/components/ui/Icon';
import { useAssistantStore } from '@/stores/assistantStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { usePresence } from '@/lib/motion';

/** 球位置（localStorage；只是使用习惯，不参与导出）。 */
const POSITION_KEY = 'knowledge-nav.assistant.ball';
const NARROW_BREAKPOINT = 640;
const BALL_SIZE = 56;
const BALL_SIZE_NARROW = 48;
/** 拖动超过这个像素才算拖，否则算点击。 */
const DRAG_THRESHOLD = 4;

interface BallPosition {
  x: number;
  y: number;
}

function viewportSize(): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: 1024, height: 768 };
  return { width: window.innerWidth, height: window.innerHeight };
}

function ballSize(): number {
  return viewportSize().width < NARROW_BREAKPOINT ? BALL_SIZE_NARROW : BALL_SIZE;
}

function clampBall(position: BallPosition, size: number): BallPosition {
  const rect = clampRect(
    { x: position.x, y: position.y, width: size, height: size },
    viewportSize(),
    FLOATING_MARGIN,
  );
  return { x: rect.x, y: rect.y };
}

function readSavedPosition(): BallPosition | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    const raw = localStorage.getItem(POSITION_KEY);
    if (raw === null) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const { x, y } = parsed as { x?: unknown; y?: unknown };
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
      return undefined;
    }
    return { x, y };
  } catch {
    return undefined;
  }
}

function savePosition(position: BallPosition): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(POSITION_KEY, JSON.stringify(position));
  } catch {
    // 记不住位置不影响使用（隐私模式 / 配额满）。
  }
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  baseX: number;
  baseY: number;
  moved: boolean;
}

export function AssistantBall() {
  const open = useAssistantStore((state) => state.open);
  const busy = useAssistantStore((state) => state.busy);
  const unread = useAssistantStore((state) => state.unread);
  const setOpen = useAssistantStore((state) => state.setOpen);
  const visible = useSettingsStore((state) => state.showAssistantBall);
  const [size, setSize] = useState(ballSize);
  const [position, setPosition] = useState<BallPosition | undefined>(readSavedPosition);
  const dragRef = useRef<DragState | null>(null);
  const suppressClickRef = useRef(false);
  const presence = usePresence(visible);

  // 视口变化：48/56 切换 + 把记忆位置夹回可视区（窗口缩小后别把球留在屏幕外）。
  useEffect(() => {
    const handleResize = (): void => {
      const nextSize = ballSize();
      setSize(nextSize);
      setPosition((current) => (current === undefined ? current : clampBall(current, nextSize)));
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  if (!presence.mounted) return null;

  const toggle = (): void => setOpen(!open);

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (event.button !== 0) return;
    suppressClickRef.current = false;
    const rect = event.currentTarget.getBoundingClientRect();
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      baseX: rect.left,
      baseY: rect.top,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
    drag.moved = true;
    setPosition(clampBall({ x: drag.baseX + dx, y: drag.baseY + dy }, size));
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // 指针已经被系统收回，忽略。
    }
    if (drag.moved) {
      setPosition((current) => {
        if (current !== undefined) savePosition(current);
        return current;
      });
      suppressClickRef.current = true;
      return;
    }
    toggle();
  };

  // 指针路径已经在 pointerup 里切换；这里只接键盘（Enter/Space 的 click 事件 detail=0）。
  const handleClick = (event: ReactMouseEvent<HTMLButtonElement>): void => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (event.detail === 0) toggle();
  };

  return (
    <div
      className="kn-popover fixed z-[44]"
      data-state={presence.closing ? 'closing' : 'open'}
      style={
        position === undefined
          ? { right: 24, bottom: 24, width: size, height: size, transformOrigin: '50% 50%' }
          : { left: position.x, top: position.y, width: size, height: size, transformOrigin: '50% 50%' }
      }
    >
      <button
        type="button"
        aria-label={open ? '关闭学习助手' : '打开学习助手'}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="学习助手（Alt+Q）"
        data-assistant-ball="true"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onClick={handleClick}
        className="pressable flex h-full w-full touch-none cursor-grab items-center justify-center rounded-full border-2 border-ink/85 bg-surface text-ink shadow-pop active:cursor-grabbing"
      >
        <Icon name="message" size={Math.round(size * 0.4)} />
        {unread && !open ? (
          <span
            aria-hidden="true"
            className="anim-pop absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-surface bg-warning animate-pulse-soft"
          />
        ) : null}
        {busy ? (
          <span
            aria-hidden="true"
            title="正在回答…"
            className="anim-fade absolute -bottom-0.5 -left-0.5 h-2.5 w-2.5 rounded-full bg-teal animate-pulse-soft"
          />
        ) : null}
      </button>
    </div>
  );
}
