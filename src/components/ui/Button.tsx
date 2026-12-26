import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Icon } from './Icon';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'lg';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-teal text-on-solid hover:bg-teal/90 btn-solid sticker',
  secondary: 'bg-surface text-ink border border-line-strong hover:bg-sunken sticker',
  ghost: 'text-ink-soft hover:bg-sunken hover:text-ink',
  danger: 'bg-danger text-on-solid hover:bg-danger/90 sticker',
};

const SIZES: Record<Size, string> = {
  sm: 'h-9 px-3.5 text-[13px] gap-1.5',
  md: 'h-11 px-5 text-sm gap-2',
  lg: 'h-12 px-6 text-base gap-2',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  icon?: ReactNode;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  icon,
  className,
  children,
  disabled,
  ...rest
}: ButtonProps) {
  return (
    <button
      className={[
        'inline-flex items-center justify-center rounded-full font-medium',
        'pressable select-none',
        'disabled:pointer-events-none disabled:border-line disabled:bg-sunken disabled:text-ink-soft disabled:shadow-none',
        VARIANTS[variant],
        SIZES[size],
        className ?? '',
      ].join(' ')}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? <Icon name="loader" size={size === 'sm' ? 14 : 16} className="animate-spin" /> : icon}
      {children}
    </button>
  );
}
