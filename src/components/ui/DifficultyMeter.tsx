/**
 * 难度刻度（m06170：知识树按难易排序 + 学习过程中标注难度）。
 *
 * 形状刻意做成「信号格」而不是叶子/圆点：叶形已经被 XP 用过、圆点已经被层级与掌握度用过，
 * 再叠一种圆点会让同一张图上三种语义打架。5 根竖条 = 1–5 级，亮几根就是几级。
 */
import { DIFFICULTY_META } from '@/services/difficulty';
import type { QuizDifficulty } from '@/types';

const BAR_HEIGHT = [5, 7, 9, 11, 13];
const BAR_WIDTH = { xs: 2, sm: 2.5, md: 3 } as const;
const BAR_GAP = { xs: 1.5, sm: 2, md: 2.5 } as const;

export interface DifficultyMeterProps {
  level: QuizDifficulty;
  /** xs = 知识树节点里；sm = 候选卡/术语；md = 标题旁。 */
  size?: 'xs' | 'sm' | 'md';
  /** 覆盖取色（默认用难度色阶）。 */
  color?: string;
  className?: string;
}

export function DifficultyMeter({ level, size = 'sm', color, className }: DifficultyMeterProps) {
  const meta = DIFFICULTY_META[level];
  const barWidth = BAR_WIDTH[size];
  const gap = BAR_GAP[size];
  return (
    <span
      className={['inline-flex items-end shrink-0', className ?? ''].join(' ')}
      style={{ gap, height: BAR_HEIGHT[BAR_HEIGHT.length - 1] }}
      role="img"
      aria-label={'难度 ' + meta.label + '（' + level + '/5）'}
      title={'难度：' + meta.label + '（' + level + '/5）· ' + meta.hint}
      data-difficulty={level}
    >
      {BAR_HEIGHT.map((height, index) => {
        const filled = index < level;
        return (
          <span
            key={index}
            aria-hidden="true"
            className="rounded-[1px]"
            style={{
              width: barWidth,
              height: size === 'xs' ? Math.max(4, height - 2) : height,
              background: filled ? (color ?? meta.color) : 'var(--color-line-strong)',
              opacity: filled ? 1 : 0.55,
            }}
          />
        );
      })}
    </span>
  );
}

export interface DifficultyTagProps {
  level: QuizDifficulty;
  /** 是否带上「难度」两个字与数字（标题旁用）。 */
  detailed?: boolean;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}

/** 「◱ 进阶 3/5」这类文字胶囊内容（放到 Badge 里用）。 */
export function DifficultyTag({ level, detailed = false, size = 'sm', className }: DifficultyTagProps) {
  const meta = DIFFICULTY_META[level];
  return (
    <span className={['inline-flex items-center gap-1.5', className ?? ''].join(' ')}>
      <DifficultyMeter level={level} size={size} />
      <span style={{ color: meta.color }}>{detailed ? meta.label + ' ' + level + '/5' : meta.label}</span>
    </span>
  );
}
