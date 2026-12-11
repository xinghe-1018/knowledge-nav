import { useEffect, useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { useCognitionStore } from '@/stores/cognitionStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { costLedger } from '@/services/llm/cost';
import { llmCache } from '@/services/llm/cache';
import { exportFileName } from '@/services/persistence/exportImport';
import { saveBlob, saveBlobAs } from '@/services/fileTarget';
import { describeSave, fmt } from './shared';

/**
 * 成本分组（M8.2）：累计 token / 缓存命中 / 调用次数 + 任务汇总 + 逐条明细（<details>）
 * + 生成缓存管理 + 导出已生成内容。逻辑与旧设置页「成本」卡一致。
 */
export function CostCard() {
  const settings = useSettingsStore();
  const nodes = useCognitionStore((s) => s.nodes);
  const [entries, setEntries] = useState(() => costLedger.list());
  const [cacheCount, setCacheCount] = useState(() => llmCache.size());
  const [cacheNote, setCacheNote] = useState<string | null>(null);
  const [generatedState, setGeneratedState] = useState<{ busy: boolean; message: string | null }>({ busy: false, message: null });

  useEffect(() => {
    const timer = setInterval(() => { setEntries([...costLedger.list()]); setCacheCount(llmCache.size()); }, 1200);
    return () => clearInterval(timer);
  }, []);

  const totals = costLedger.totals();
  const used = totals.promptTokens + totals.completionTokens;
  const hitRate = totals.calls > 0 ? Math.round((totals.cacheHits / totals.calls) * 100) : 0;
  const tasks = [...new Set(entries.map((entry) => entry.task))].sort();
  const cacheHint = settings.mockMode
    ? '当前是 mock 模式：不写生成缓存（也不烧 token）；关掉 mock 改用真模型后，这里才会累计。'
    : '命中就省掉这次调用、不烧 token；只想让某一个节点换新内容，用那个节点的「重新生成」即可，不必清缓存。换模型或改 Prompt 版本会自动换键，旧缓存不再命中。';

  const clearCache = () => {
    const before = llmCache.size();
    llmCache.clear();
    setCacheCount(0);
    setCacheNote(before === 0 ? '缓存本来就是空的。' : '已清空 ' + before + ' 条生成缓存；已生成过的节点下次打开会重新生成（会消耗 token）。');
  };

  /** 把已生成的内容（节点正文 + 术语/候选/题目缓存）导成一个 JSON，位置同数据 tab 的默认保存位置。 */
  const exportGenerated = async (mode: 'default' | 'as' = 'default') => {
    setGeneratedState({ busy: true, message: null });
    try {
      const rows = Object.values(nodes).filter((node) => node.content !== undefined);
      const cacheRows = llmCache.entries();
      const payload = {
        app: 'knowledge-nav',
        kind: 'generated-content',
        exportedAt: new Date().toISOString(),
        note: '节点正文来自工作副本；cache 是「生成缓存」里的原始输出（节点正文 / 术语 / 候选 / 题目）。',
        nodes: rows.map((node) => ({
          id: node.id,
          label: node.label,
          canonicalKey: node.canonicalKey,
          granularity: node.granularity,
          parentIds: node.parentIds,
          summary: node.summary ?? null,
          content: node.content ?? null,
        })),
        cache: cacheRows,
      };
      const name = exportFileName(Date.now()).replace(/^knowledge-nav-/, 'knowledge-nav-生成内容-');
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const result = mode === 'as' ? await saveBlobAs(blob, name, '生成内容导出') : await saveBlob(blob, name);
      setGeneratedState({ busy: false, message: describeSave(result, name) + '（' + rows.length + ' 个节点正文 · ' + cacheRows.length + ' 条缓存）' + (result.error ? ' ' + result.error : '') });
    } catch (caught) {
      setGeneratedState({ busy: false, message: '导出失败：' + (caught instanceof Error ? caught.message : String(caught)) });
    }
  };

  return (
    <Card>
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold"><Icon name="scroll" size={16} className="text-accent" />成本（累计 · 跨刷新保留）</h2>
        <Button size="sm" variant="ghost" onClick={() => { costLedger.reset(); setEntries([]); }}>清零</Button>
      </div>
      <div className="mb-4 grid grid-cols-3 gap-3 text-center">
        <div className="rounded-md bg-sunken py-3">
          <p className="text-lg font-semibold tabular-nums text-ink">{fmt(used)}</p>
          <p className="text-xs text-muted">token 累计</p>
        </div>
        <div className="rounded-md bg-sunken py-3">
          <p className="text-lg font-semibold tabular-nums text-ink">{hitRate}%</p>
          <p className="text-xs text-muted">缓存命中</p>
        </div>
        <div className="rounded-md bg-sunken py-3">
          <p className="text-lg font-semibold tabular-nums text-ink">{totals.calls}</p>
          <p className="text-xs text-muted">调用次数</p>
        </div>
      </div>
      {/* 用户 m07597：不做预算告警——token 记账是为了跨刷新保留、下次复用缓存少烧 token，不是拿来卡额度的 */}
      {tasks.length > 0 ? (
        <table className="w-full text-sm">
          <thead><tr className="border-b border-line text-left text-xs text-muted"><th className="py-1.5 font-medium">任务</th><th className="py-1.5 font-medium">次数</th><th className="py-1.5 font-medium">token</th><th className="py-1.5 font-medium">缓存</th></tr></thead>
          <tbody>
            {tasks.map((task) => {
              const rows = entries.filter((entry) => entry.task === task);
              const tokens = rows.reduce((sum, entry) => sum + entry.promptTokens + entry.completionTokens, 0);
              const hits = rows.filter((entry) => entry.cacheHit).length;
              return <tr key={task} className="border-b border-line/60"><td className="py-1.5 font-medium text-ink">{task}</td><td className="py-1.5 tabular-nums text-ink-soft">{rows.length}</td><td className="py-1.5 tabular-nums text-ink-soft">{fmt(tokens)}</td><td className="py-1.5 tabular-nums text-ink-soft">{hits}</td></tr>;
            })}
          </tbody>
        </table>
      ) : <p className="text-sm text-muted">尚无调用。浏览节点 / 测量会产生调用并记账。</p>}

      <details className="mt-4 rounded-md border border-line bg-sunken/50 px-3 py-2.5">
        <summary className="cursor-pointer select-none text-sm font-medium text-ink-soft marker:text-accent">
          逐条调用明细（{entries.length} 条）
        </summary>
        <div className="mt-2 max-h-64 overflow-auto pr-1">
          {entries.length === 0 ? (
            <p className="py-2 text-xs text-muted">还没有任何调用记录。</p>
          ) : (
            <table className="w-full text-xs">
              <thead><tr className="text-left text-muted"><th className="py-1 font-medium">时间</th><th className="py-1 font-medium">任务</th><th className="py-1 font-medium">prompt</th><th className="py-1 font-medium">completion</th><th className="py-1 font-medium">缓存</th></tr></thead>
              <tbody>
                {[...entries].reverse().map((entry, index) => (
                  <tr key={String(entry.at) + '-' + index} className="border-t border-line/50">
                    <td className="py-1 tabular-nums text-ink-soft">{new Date(entry.at).toLocaleTimeString()}</td>
                    <td className="py-1 text-ink-soft">{entry.task}</td>
                    <td className="py-1 tabular-nums text-ink-soft">{entry.promptTokens}</td>
                    <td className="py-1 tabular-nums text-ink-soft">{entry.completionTokens}</td>
                    <td className="py-1 text-ink-soft">{entry.cacheHit ? '命中' : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </details>

      <div className="mt-4 flex flex-wrap items-start justify-between gap-3 border-t border-line pt-3">
        <p className="min-w-0 flex-1 text-xs leading-5 text-muted">
          生成缓存 <span className="font-semibold tabular-nums text-ink-soft">{cacheCount}</span> 条。{cacheHint}
        </p>
        <Button size="sm" variant="ghost" icon={<Icon name="trash" size={14} />} onClick={clearCache}>清空生成缓存</Button>
        <div className="basis-full flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" loading={generatedState.busy} icon={<Icon name="download" size={14} />} onClick={() => void exportGenerated('default')}>导出生成内容</Button>
          <Button size="sm" variant="ghost" icon={<Icon name="external" size={14} />} onClick={() => void exportGenerated('as')}>另存到其他位置…</Button>
        </div>
        {generatedState.message !== null ? <p className="basis-full text-xs text-success">{generatedState.message}</p> : null}
        {cacheNote !== null ? <p className="basis-full text-xs text-success">{cacheNote}</p> : null}
      </div>
    </Card>
  );
}
