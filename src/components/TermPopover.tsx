import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card } from './ui/Card';
import { Button } from './ui/Button';
import { Icon } from './ui/Icon';
import { Skeleton } from './ui/Skeleton';
import { peekTermBrief, loadTermBrief } from '@/services/termLookup';

/**
 * 术语简介弹窗（§9.4 / H8）：≤60 字简介 + 「详细」压栈进 /term/:key；Esc/外点关闭，**不压栈**。
 * 数据走 termLookup（T7 + 网关缓存 + 内存秒开），不再直接调网关。
 */
export function TermPopover({
  termKey,
  context,
  onClose,
  onOpenDetail,
}: {
  termKey: string;
  context: string;
  onClose: () => void;
  /** 由页面负责压栈（openTermDetail）并导航；缺省时直接跳 /term/:key（仍会被视图栈同步补一项）。 */
  onOpenDetail?: (termKey: string) => void;
}) {
  const navigate = useNavigate();
  const [brief, setBrief] = useState<string | null>(() => peekTermBrief(termKey) ?? null);
  const [loading, setLoading] = useState(brief === null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    const cached = peekTermBrief(termKey);
    if (cached !== undefined) {
      setBrief(cached);
      setLoading(false);
      return () => { cancelled = true; };
    }
    setLoading(true);
    setError(null);
    loadTermBrief({ termKey, label: termKey, context })
      .then((result) => { if (!cancelled) { setBrief(result.brief); setLoading(false); } })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setError(caught instanceof Error ? caught.message : String(caught));
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [termKey, context]);

  const openDetail = () => {
    onClose();
    if (onOpenDetail) onOpenDetail(termKey);
    else navigate('/term/' + encodeURIComponent(termKey));
  };

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={'术语简介：' + termKey}>
      <div className="anim-fade absolute inset-0 bg-ink/25 backdrop-blur-[1px]" onClick={onClose} />
      <Card className="anim-pop-sm relative z-10 w-full max-w-sm shadow-pop">
        <div className="flex items-start justify-between gap-3">
          <h3 className="flex items-center gap-2 text-base font-semibold text-ink">
            <Icon name="bookmark" size={16} className="text-accent" />{termKey}
          </h3>
          <button type="button" onClick={onClose} aria-label="关闭简介" className="rounded p-1 text-muted hover:bg-sunken hover:text-ink">
            <Icon name="x" size={16} />
          </button>
        </div>
        {loading ? <Skeleton className="mt-3 h-12" /> : error ? (
          <p className="mt-2 text-sm text-danger">{error}</p>
        ) : (
          <p className="mt-2 text-sm leading-6 text-ink-soft">{brief}</p>
        )}
        <div className="mt-4 flex gap-2">
          <Button size="sm" variant="primary" icon={<Icon name="chevron-right" size={14} />} onClick={openDetail}>
            详细
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose}>关闭</Button>
        </div>
      </Card>
    </div>
  );
}
