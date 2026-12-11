import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from '../ui/Icon';
import { menuPosition } from './geometry';

/** 右键菜单（M8.1）：portal + fixed，压在所有窗与模态之上（z 60）；同一时刻只存在一个。 */

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: IconName;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
}

export interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

const MENU_WIDTH = 220;
const ITEM_HEIGHT = 36;

export function ContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ x: number; y: number }>(() => ({ x, y }));

  // 先量真实高度再定位置（菜单项数量决定高度），量不到就用估算值
  useLayoutEffect(() => {
    const height = ref.current?.offsetHeight || items.length * ITEM_HEIGHT + 8;
    setPos(menuPosition(x, y, MENU_WIDTH, height, { width: window.innerWidth, height: window.innerHeight }));
  }, [x, y, items.length]);

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus({ preventScroll: true });
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [onClose]);

  const run = (item: ContextMenuItem) => {
    if (item.disabled) return;
    onClose();
    item.onSelect();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const enabled = items.map((item, index) => (item.disabled ? -1 : index)).filter((index) => index >= 0);
    if (enabled.length === 0) return;
    const at = enabled.indexOf(active);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive(enabled[(at + 1) % enabled.length]);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(enabled[(at - 1 + enabled.length) % enabled.length]);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActive(enabled[0]);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActive(enabled[enabled.length - 1]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label="节点操作"
      onKeyDown={onKeyDown}
      className="anim-pop-sm fixed z-[60] w-[220px] overflow-hidden rounded-lg border-2 border-ink/85 bg-surface py-1 shadow-pop"
      style={{ left: pos.x, top: pos.y }}
    >
      {items.map((item, index) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          disabled={item.disabled}
          onClick={() => run(item)}
          onMouseEnter={() => setActive(index)}
          className={[
            'flex w-full items-center gap-2 px-3 text-left text-sm transition-colors',
            'h-9 disabled:cursor-not-allowed disabled:opacity-40',
            item.danger ? 'text-danger' : 'text-ink',
            active === index && !item.disabled ? 'bg-sunken' : 'hover:bg-sunken',
          ].join(' ')}
        >
          {item.icon ? <Icon name={item.icon} size={14} className="shrink-0 opacity-70" /> : null}
          <span className="truncate">{item.label}</span>
        </button>
      ))}
    </div>,
    document.body,
  );
}
