import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { costLedger } from '@/services/llm/cost';
import { Icon } from './ui/Icon';

function fmt(n: number): string {
  return n < 1000 ? String(n) : (n / 1000).toFixed(1) + 'K';
}

/**
 * 顶栏累计 token + 缓存命中率（OUTLINE §9.8 CostMeter）。
 * 不做软预算告警（用户 m07597）：token 记账是为了下次复用缓存、少烧 token，不是额度限制。
 */
export function CostMeter() {
  const location = useLocation();
  const [totals, setTotals] = useState(() => costLedger.totals());

  useEffect(() => {
    const read = () => setTotals(costLedger.totals());
    read();
    const timer = setInterval(read, 1000);
    return () => clearInterval(timer);
  }, [location.pathname]);

  const used = totals.promptTokens + totals.completionTokens;
  const hitRate = totals.calls > 0 ? Math.round((totals.cacheHits / totals.calls) * 100) : 0;

  return (
    <Link
      to="/settings"
      className="hidden items-center gap-1.5 rounded-full border-2 border-wood bg-warning-soft px-3 py-1 text-xs font-bold tabular-nums text-wood pressable sm:flex"
      title="累计 token（跨刷新保留）· 已生成的内容会缓存复用，命中不重烧 · 点开看明细"
      aria-label="token 消耗，点开看成本明细"
    >
      <Icon name="coin" size={13} />
      <span>{fmt(used)} tokens</span>
      <span className="text-line-strong">·</span>
      <span>缓存 {hitRate}%</span>
    </Link>
  );
}
