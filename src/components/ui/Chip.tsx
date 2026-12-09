import type { ButtonHTMLAttributes, ReactNode } from 'react';

export interface ChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  selected?: boolean;
  icon?: ReactNode;
}

/** 可选中的圆角 chip（方向选择 / 术语 / 过滤）。 */
export function Chip({ selected = false, icon, className, children, ...rest }: ChipProps) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      className={[
        'inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-sm chip-quest sticker',
        'pressable',
        selected
          ? 'border-accent-line bg-accent-soft text-accent-hover font-medium'
          : 'border-line bg-surface text-ink-soft hover:border-line-strong hover:bg-sunken',
        className ?? '',
      ].join(' ')}
      {...rest}
    >
      {icon}
      {children}
    </button>
  );
}
