import type { Mastery } from '@/types';

const COLOR: Record<Mastery, string> = {
  unknown: 'bg-mastery-unknown',
  blurry: 'bg-mastery-blurry',
  understood: 'bg-mastery-understood',
  applied: 'bg-mastery-applied',
  confused: 'bg-mastery-confused',
};

export const MASTERY_LABEL: Record<Mastery, string> = {
  unknown: '未测',
  blurry: '模糊',
  understood: '理解',
  applied: '会用',
  confused: '混淆',
};

export function MasteryDot({ mastery, size = 10, className }: { mastery: Mastery; size?: number; className?: string }) {
  return (
    <span
      className={['inline-block shrink-0 rounded-full', COLOR[mastery], className ?? ''].join(' ')}
      style={{ width: size, height: size }}
      title={MASTERY_LABEL[mastery]}
      aria-label={MASTERY_LABEL[mastery]}
    />
  );
}
