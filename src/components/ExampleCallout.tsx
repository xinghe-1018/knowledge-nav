import { Icon, type IconName } from './ui/Icon';
import { MarkdownView } from './ui/MarkdownView';
import type { ContentExample } from '@/types';

/** 例子的三种形态 → 界面上的标签与图标（文案贴近营地图鉴的说话方式，不用「示例」这种黑话）。 */
const EXAMPLE_META: Record<ContentExample['kind'], { label: string; icon: IconName }> = {
  analogy: { label: '打个比方', icon: 'sparkles' },
  case: { label: '看个实例', icon: 'scroll' },
  diagram: { label: '文字示意', icon: 'map' },
};

/**
 * 「先看个例子」卡片（2026-12-09 用户 m07570）：每个知识点都带一个辅助理解的东西。
 *
 * 为什么独立成卡而不是留正文里：正文由模型自由组织，例子可能被埋在中段；
 * 这里固定在正文最前面，一眼就能看到，kind 决定标签（类比 / 实例 / 文字示意）。
 */
/**
 * 流式生成中的例子占位卡（m07797）：与最终卡片同款边框/位置，只把内容换成骨架。
 * 目的：例子在生成完成瞬间插到正文最前面时，页面不会整体跳一下。
 */
export function ExamplePlaceholder() {
  return (
    <section
      data-example="pending"
      aria-label="辅助理解的例子：正在生成"
      className="mt-4 rounded-xl border-2 border-dashed border-teal/30 bg-teal-soft/25 p-4"
    >
      <p className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-[0.12em] text-teal/80">
        <Icon name="sparkles" size={14} />
        先看个例子
        <span className="rounded-full bg-teal/10 px-2 py-0.5 text-[10px] font-bold tracking-normal">准备中</span>
      </p>
      <div className="mt-2.5 space-y-2" aria-hidden>
        <div className="h-3.5 w-2/5 animate-pulse-soft rounded bg-teal/10" />
        <div className="h-3 w-full animate-pulse-soft rounded bg-teal/10" />
        <div className="h-3 w-4/5 animate-pulse-soft rounded bg-teal/10" />
      </div>
    </section>
  );
}

export function ExampleCallout({
  example, onTermClick, onKwClick, onTermContextMenu, onKwContextMenu,
}: {
  example: ContentExample;
  onTermClick?: (termKey: string) => void;
  onKwClick?: (canonicalKey: string, displayText?: string) => void;
  onTermContextMenu?: (termKey: string, x: number, y: number) => void;
  onKwContextMenu?: (canonicalKey: string, displayText: string | undefined, x: number, y: number) => void;
}) {
  const meta = EXAMPLE_META[example.kind];
  return (
    <section
      data-example={example.kind}
      aria-label={'辅助理解的例子：' + example.title}
      className="mt-4 rounded-xl border-2 border-teal/35 bg-teal-soft/45 p-4"
    >
      <p className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-[0.12em] text-teal">
        <Icon name={meta.icon} size={14} />
        先看个例子
        <span className="rounded-full bg-teal/15 px-2 py-0.5 text-[10px] font-bold tracking-normal">{meta.label}</span>
      </p>
      <p className="mt-1.5 text-sm font-semibold text-ink">{example.title}</p>
      <MarkdownView
        content={example.body}
        onTermClick={onTermClick}
        onKwClick={onKwClick}
        {...(onTermContextMenu === undefined ? {} : { onTermContextMenu })}
        {...(onKwContextMenu === undefined ? {} : { onKwContextMenu })}
        className="mt-1 text-sm leading-6 text-ink-soft"
      />
    </section>
  );
}
