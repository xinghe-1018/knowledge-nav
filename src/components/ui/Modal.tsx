import { useEffect, useRef, type ReactNode } from 'react';

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

export interface ModalProps {
  /** 可见标题 h3 的 id，读屏名称必须等于眼睛看到的标题。 */
  labelledBy: string;
  onClose: () => void;
  /** 触发器的元素。默认记住打开时的 activeElement；异步打开的导入对话框应显式传入原按钮。 */
  returnFocusTo?: HTMLElement | null;
  children: ReactNode;
}

/**
 * 共享模态框（U3）：初始焦点进框、背景 inert、Tab 首尾循环、Esc 取消、关闭后还焦点给触发器。
 * 不改变各对话框原有的内容、按钮或业务流程。
 */
export function Modal({ labelledBy, onClose, returnFocusTo = null, children }: ModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    const openedFrom = returnFocusTo instanceof HTMLElement && returnFocusTo.isConnected
      ? returnFocusTo
      : document.activeElement instanceof HTMLElement ? document.activeElement : null;

    // 给 dialog 到 body 的每一层旁支加 inert：背景不能被 Tab / 点击 / 读屏穿透。
    const inerted = new Map<HTMLElement, boolean>();
    const inertSiblingTree = (node: Element) => {
      if (!(node instanceof HTMLElement) || node.contains(dialog) || inerted.has(node)) return;
      inerted.set(node, node.inert);
      node.inert = true;
    };
    let current: Element = dialog;
    while (current.parentElement !== null) {
      const parent = current.parentElement;
      for (const sibling of Array.from(parent.children)) {
        if (sibling !== current) inertSiblingTree(sibling);
      }
      if (parent === document.body) break;
      current = parent;
    }

    dialog.focus({ preventScroll: true });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE))
        .filter((item) => !item.hasAttribute('disabled') && item.getAttribute('aria-hidden') !== 'true');
      if (items.length === 0) {
        event.preventDefault();
        dialog.focus({ preventScroll: true });
        return;
      }
      const active = document.activeElement;
      const index = active instanceof HTMLElement ? items.indexOf(active) : -1;
      if (index === -1) {
        event.preventDefault();
        (event.shiftKey ? items[items.length - 1]! : items[0]!).focus({ preventScroll: true });
        return;
      }
      if (!event.shiftKey && index === items.length - 1) {
        event.preventDefault();
        items[0]!.focus({ preventScroll: true });
      } else if (event.shiftKey && index === 0) {
        event.preventDefault();
        items[items.length - 1]!.focus({ preventScroll: true });
      }
    };
    document.addEventListener('keydown', onKeyDown, true);

    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      for (const [element, wasInert] of inerted) element.inert = wasInert;
      if (openedFrom !== null && openedFrom.isConnected) openedFrom.focus({ preventScroll: true });
    };
    // 仅在打开时捕获触发器和挂监听；onClose 用 ref 取最新值。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 框内步骤切换会卸载刚才的焦点按钮（例如冲突确认 → 返回）。只要对话框还在，焦点必须留在框内。
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog !== null && !dialog.contains(document.activeElement)) dialog.focus({ preventScroll: true });
  });

  return (
    <div
      ref={dialogRef}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelledBy}
      tabIndex={-1}
    >
      <div className="anim-fade absolute inset-0 bg-ink/25" onClick={onClose} aria-hidden="true" />
      {children}
    </div>
  );
}

