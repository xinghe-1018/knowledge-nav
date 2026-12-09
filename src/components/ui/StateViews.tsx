import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import { Button } from './Button';
import { Skeleton } from './Skeleton';

/** 全站统一三态（铁律 10 / OUTLINE §9.8）。 */

export function LoadingState({ label = '加载中…' }: { label?: string }) {
  return (
    <div className="flex items-center gap-3 py-10 text-muted" role="status" aria-live="polite">
      <Icon name="loader" size={20} className="animate-spin text-accent" />
      <span className="text-sm">{label}</span>
    </div>
  );
}

export function EmptyState({
  icon = 'info', title, description, action,
}: { icon?: IconName; title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-line-strong bg-surface/60 px-6 py-14 text-center">
      <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-sunken text-muted">
        <Icon name={icon} size={22} />
      </span>
      <h3 className="text-base font-semibold text-ink">{title}</h3>
      {description ? <p className="mt-1.5 max-w-sm text-sm text-muted">{description}</p> : null}
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}

export function ErrorState({
  title = '生成失败', description, onRetry, hint, extra,
}: { title?: string; description?: string; onRetry?: () => void; hint?: string; extra?: ReactNode }) {
  return (
    <div className="rounded-lg border border-danger/30 bg-danger-soft/50 px-5 py-6" role="alert">
      <div className="flex items-start gap-3">
        <Icon name="alert" size={20} className="mt-0.5 shrink-0 text-danger" />
        <div className="flex-1">
          <h3 className="text-sm font-semibold text-ink">{title}</h3>
          {description ? <p className="mt-1 text-sm text-ink-soft">{description}</p> : null}
          {hint ? <p className="mt-2 text-xs text-muted">{hint}</p> : null}
          {onRetry || extra ? (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {onRetry ? (
                <Button size="sm" variant="secondary" icon={<Icon name="refresh" size={14} />} onClick={onRetry}>
                  重试
                </Button>
              ) : null}
              {extra}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export { Skeleton };
