import { useEffect, useRef, useState } from 'react';
import { xpPercent } from '@/lib/game';
import { MOTION, useReducedMotion } from '@/lib/motion';

function cn(...parts: Array<string | false | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/** 数字 count-up（跟随同一节奏）；减少动态效果时直接给终值，而且设置中途改也立即生效。 */
function useCountUp(target: number, duration = MOTION.slow): number {
  const reduced = useReducedMotion();
  const [n, setN] = useState(0);
  const fromRef = useRef(0);
  useEffect(() => {
    if (reduced) {
      fromRef.current = target;
      setN(target);
      return;
    }
    const from = fromRef.current;
    const t0 = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / duration);
      const v = Math.round(from + (target - from) * (1 - Math.pow(1 - k, 3)));
      fromRef.current = v;
      setN(v);
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, duration, reduced]);
  return reduced ? target : n;
}

/** 掌握度 XP 条：斜纹流动内层（transform-only），值仍来自认知置信度（只读展示）。 */
export function XpBar({
  value,
  label,
  ariaLabel,
  tone = 'success',
  className,
}: {
  value: number;
  label?: string;
  /** 读屏用的更准确名称；视觉上的 label 仍可保持简短。 */
  ariaLabel?: string;
  tone?: 'success' | 'accent' | 'warning';
  className?: string;
}) {
  const pct = xpPercent(value);
  const shown = useCountUp(pct);
  const xpColor =
    tone === 'accent' ? 'var(--color-accent)' : tone === 'warning' ? 'var(--color-warning)' : 'var(--color-success)';
  return (
    <div className={cn('flex items-center gap-2', className)}>
      {label ? <span className="shrink-0 text-xs font-bold text-ink-soft">{label}</span> : null}
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-label={ariaLabel ?? label ?? '掌握度'}
        className="h-3 min-w-16 flex-1 overflow-hidden rounded-full border-2 border-ink/70 bg-sunken"
      >
        <div
          className="relative h-full w-full overflow-hidden rounded-full transition-transform duration-[var(--motion-slow)] ease-out"
          style={{ transform: 'scaleX(' + pct / 100 + ')', transformOrigin: 'left center' }}
        >
          <div className="xp-stripe" style={{ ['--xp-c' as string]: xpColor }} />
        </div>
      </div>
      <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted">{shown}%</span>
    </div>
  );
}

/** 难度叶片 pips（1–5）：升难时新点亮的那片 pop 一下（偶发反馈）。 */
export function DifficultyPips({ level, max = 5 }: { level: number; max?: number }) {
  const lv = Math.min(max, Math.max(0, Math.round(level)));
  const prevRef = useRef(lv);
  const popped = lv > prevRef.current ? lv - 1 : -1;
  useEffect(() => {
    prevRef.current = lv;
  }, [lv]);
  return (
    <span className="inline-flex items-center gap-1.5" role="img" aria-label={'难度 ' + lv + ' / ' + max}>
      <span className="text-xs text-muted">难度</span>
      {Array.from({ length: max }, (_, i) => (
        <span
          key={i}
          className={cn(
            'h-3 w-3 -rotate-45 rounded-[50%_50%_50%_0] border-2',
            i < lv ? 'border-ink/70 bg-warning' : 'border-line bg-sunken',
            i === popped && 'pip-pop',
          )}
        />
      ))}
    </span>
  );
}

/** 顶栏玩家等级徽章（木牌）。 */
export function LevelBadge({ level, title }: { level: number; title: string }) {
  return (
    <span className="sticker rounded-full bg-wood px-2.5 py-0.5 text-[11px] font-extrabold text-on-solid">
      Lv.{level} {title}
    </span>
  );
}
