import type { HTMLAttributes } from 'react';

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  /** 去掉默认内边距（用于自定义布局，如题卡/候选卡）。 */
  flush?: boolean;
  interactive?: boolean;
}

export function Card({ flush = false, interactive = false, className, children, ...rest }: CardProps) {
  return (
    <div
      className={[
        'rounded-xl border border-line bg-surface shadow-card sticker',
        interactive ? 'transition-[border-color,box-shadow,transform] duration-[var(--motion-base)] ease-out hover:border-line-strong hover:shadow-pop hover:-translate-y-px' : '',
        flush ? '' : 'p-6',
        className ?? '',
      ].join(' ')}
      {...rest}
    >
      {children}
    </div>
  );
}
