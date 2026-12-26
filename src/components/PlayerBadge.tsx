import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Icon } from '@/components/ui/Icon';
import { Button } from '@/components/ui/Button';
import { rankProgress } from '@/lib/game';
import { useCognitionStore } from '@/stores/cognitionStore';
import { usePresence } from '@/lib/motion';

/**
 * 顶栏玩家等级徽章：点开是等级进度卡（m01966 用户反馈「点了没反应」）。
 * 只读展示，不写认知状态；「去知识树」跳到已点亮节点。
 */
export function PlayerBadge() {
  const navigate = useNavigate();
  const mastered = useCognitionStore(
    (s) => Object.values(s.states).filter((st) => st.mastery === 'understood' || st.mastery === 'applied').length,
  );
  const progress = rankProgress(mastered);
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const presence = usePresence(open);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event: MouseEvent) => {
      if (boxRef.current !== null && !boxRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="relative" ref={boxRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={'学者等级 Lv.' + progress.current.level + ' ' + progress.current.title + ' · 点开看升级进度'}
        className="sticker flex items-center gap-1.5 rounded-full bg-wood px-2.5 py-1 text-[11px] font-extrabold text-on-solid pressable hover:bg-wood/90"
      >
        <Icon name="star" size={12} />
        Lv.{progress.current.level} {progress.current.title}
        <Icon name="chevron-down" size={12} className={'opacity-80 transition-transform duration-[var(--motion-fast)] ease-out ' + (open ? 'rotate-180' : '')} />
      </button>
      {presence.mounted ? (
        <div
          role="dialog"
          aria-label="学者等级进度"
          data-state={presence.closing ? 'closing' : 'open'}
          className="kn-popover absolute left-0 top-[calc(100%+8px)] z-40 w-64 rounded-xl border-2 border-line bg-surface p-4 text-left shadow-pop"
        >
          <p className="flex items-center gap-1.5 text-xs font-extrabold text-ink">
            <Icon name="campfire" size={14} className="text-warning" />
            学者等级 Lv.{progress.current.level} · {progress.current.title}
          </p>
          <p className="mt-1 text-[11px] leading-5 text-muted">已点亮 {mastered} 个概念。</p>
          <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full border-2 border-ink/70 bg-sunken">
            <div
              className="xp-fill h-full w-full rounded-full transition-transform duration-[var(--motion-slow)] ease-out"
              style={{
                transform: 'scaleX(' + progress.ratio + ')',
                transformOrigin: 'left center',
                ['--xp-c' as string]: 'var(--color-success)',
              }}
            />
          </div>
          <p className="mt-2 text-[11px] leading-5 text-ink-soft">
            {progress.next === undefined
              ? '已经是最高等级，继续把概念点亮到底。'
              : '再点亮 ' + progress.need + ' 个概念升到 Lv.' + progress.next.level + ' ' + progress.next.title + '。'}
          </p>
          <Button
            size="sm"
            variant="secondary"
            className="mt-3 w-full"
            icon={<Icon name="map" size={14} />}
            onClick={() => {
              setOpen(false);
              navigate('/tree');
            }}
          >
            去知识树看已点亮的
          </Button>
        </div>
      ) : null}
    </div>
  );
}
