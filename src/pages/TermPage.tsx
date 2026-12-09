import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { Badge } from '@/components/ui/Badge';
import { Icon } from '@/components/ui/Icon';
import { MarkdownView } from '@/components/ui/MarkdownView';
import { ContentSkeleton } from '@/components/ui/Skeleton';
import { ErrorState } from '@/components/ui/StateViews';
import { useCognitionStore } from '@/stores/cognitionStore';
import { useViewStore } from '@/stores/viewStore';
import { useAppBack } from '@/lib/appNav';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { loadTermBrief, loadTermDetail, peekTermBrief } from '@/services/termLookup';
import { openNodeContent, openTermDetail } from '@/services/viewNavigator';
import { resolveOrCreateConceptNode } from '@/services/measurement';
import { extractMarkerKeys, stripDuplicateHeading } from '@/services/markup';
import { DifficultyMeter } from '@/components/ui/DifficultyMeter';
import { DIFFICULTY_META } from '@/services/difficulty';
import { buildTermIndex } from '@/services/termIndex';
import type { NodeContent } from '@/types';

/**
 * 术语详细页（H9，压栈视图）：来源节点的 context 由 ?node= 指定，
 * 正文走 T8（300–600 字，网关缓存），相关术语从正文标记里取真实引用（不编造）。
 */
export function TermPage() {
  const { key } = useParams<{ key: string }>();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const back = useAppBack();
  const nodes = useCognitionStore((s) => s.nodes);

  const termKey = decodeURIComponent(key ?? '');
  /** 显示名（m05020）：术语键可能是 mdp 这种短键，/terms 点进来会带 ?label=中文名。 */
  const labelParam = params.get('label');
  const displayLabel = labelParam === null || labelParam.trim() === '' ? termKey : labelParam.trim();
  const sourceNodeId = params.get('node') ?? undefined;
  const context = (sourceNodeId === undefined ? undefined : nodes[sourceNodeId]?.label) ?? '知识导航';

  /** 上一站是不是另一个术语页（m04513：从术语进术语时，回退按钮要说明「返回上一个术语」而不是笼统的「回退到来源」）。 */
  const stack = useViewStore((s) => s.stack);
  const previousTermKey = useMemo(() => {
    const index = stack.map((entry) => entry.type === 'term-detail' && entry.termKey === termKey).lastIndexOf(true);
    // 知识树只是中转站：上一站要跳过它，按钮文案才和回退实际落点一致（m07198）
    for (let i = (index >= 0 ? index : stack.length) - 1; i >= 0; i -= 1) {
      const entry = stack[i];
      if (entry === undefined || entry.type === 'tree') continue;
      return entry.type === 'term-detail' ? entry.termKey : undefined;
    }
    return undefined;
  }, [stack, termKey]);

  const [brief, setBrief] = useState<string | null>(() => peekTermBrief(termKey) ?? null);
  const [detail, setDetail] = useState<NodeContent | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    if (sourceNodeId !== undefined && nodes[sourceNodeId] !== undefined) {
      useCognitionStore.getState().recordTermOpen(sourceNodeId, termKey);
    }
    // 只在来源/术语变化时记一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceNodeId, termKey]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const briefResult = await loadTermBrief({ termKey, label: displayLabel, context });
        if (cancelled) return;
        setBrief(briefResult.brief);
        const detailResult = await loadTermDetail({ termKey, label: displayLabel, context });
        if (!cancelled) setDetail(detailResult);
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [termKey, displayLabel, context, retryTick]);

  /** 术语难度（m06170）：取术语库里这条术语的难度（提到它的知识点里最难的一个）。 */
  const termDifficulty = useMemo(() => {
    const index = buildTermIndex({ nodes });
    const key = canonicalKeyOf(displayLabel);
    for (const group of index.groups) {
      const hit = group.terms.find((term) => term.key === termKey || canonicalKeyOf(term.label) === key);
      if (hit !== undefined) return hit.difficulty;
    }
    return undefined;
  }, [nodes, termKey, displayLabel]);

  const related = useMemo(() => {
    if (detail === null) return [];
    const { terms } = extractMarkerKeys(detail.markdown);
    return terms.filter((k) => k !== termKey && k !== canonicalKeyOf(termKey)).slice(0, 6);
  }, [detail, termKey]);

  const drillDown = () => {
    const nodeId = resolveOrCreateConceptNode({ canonicalKey: canonicalKeyOf(termKey), label: termKey, granularity: 2 });
    openNodeContent(nodeId);
    navigate('/node/' + encodeURIComponent(nodeId));
  };

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" icon={<Icon name="arrow-left" size={15} />} onClick={back}>
          {previousTermKey === undefined ? '回退到来源' : '返回上一个术语：' + previousTermKey}
        </Button>
      </div>

      <PageHeader eyebrow="术语" title={displayLabel} subtitle={brief ?? undefined} />

      {loading ? <ContentSkeleton /> : null}
      {error ? <ErrorState description={error} onRetry={() => setRetryTick((n) => n + 1)} /> : null}

      {detail !== null && !loading && !error ? (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_260px]">
          <Card className="min-w-0">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <Badge tone="neutral" icon={<Icon name="bookmark" size={12} />}>术语</Badge>
              {termDifficulty !== undefined ? (
                <Badge tone="outline" title={'难度：' + DIFFICULTY_META[termDifficulty].label + '（' + termDifficulty + '/5）· ' + DIFFICULTY_META[termDifficulty].hint}>
                  <span className="inline-flex items-center gap-1.5"><DifficultyMeter level={termDifficulty} size="xs" />难度 {DIFFICULTY_META[termDifficulty].label}</span>
                </Badge>
              ) : null}
              <Badge tone={detail.confidence === 'high' ? 'success' : detail.confidence === 'medium' ? 'warning' : 'danger'}>
                置信度 {detail.confidence}
              </Badge>
              {detail.disputed ? <Badge tone="warning">存在争议</Badge> : null}
            </div>
            <MarkdownView
              content={stripDuplicateHeading(detail.markdown, displayLabel)}
              onTermClick={(nextKey) => {
                openTermDetail(nextKey, nextKey, sourceNodeId);
                navigate('/term/' + encodeURIComponent(nextKey) + (sourceNodeId === undefined ? '' : '?node=' + encodeURIComponent(sourceNodeId)));
              }}
            />
            <section className="mt-6 border-t border-line pt-4">
              <h2 className="mb-2 text-sm font-semibold">来源</h2>
              {detail.sources.length === 0 ? (
                <p className="text-sm text-muted">没有可列出的来源，请交叉核实。</p>
              ) : (
                <ul className="space-y-1.5">
                  {detail.sources.map((s, i) => (
                    <li key={i} className="flex items-center gap-2 text-sm text-ink-soft">
                      <Badge tone="outline">{s.type}</Badge>
                      <span className="min-w-0 flex-1 truncate">{s.title}</span>
                      <span className="text-xs text-muted">未核实</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </Card>
          <aside className="space-y-4">
            <Card>
              <h2 className="mb-3 text-sm font-semibold">正文里的相关术语</h2>
              {related.length === 0 ? (
                <p className="text-sm text-muted">这篇正文没有标记其他术语。</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {related.map((r) => (
                    <Chip
                      key={r}
                      onClick={() => {
                        openTermDetail(r, r, sourceNodeId);
                        navigate('/term/' + encodeURIComponent(r) + (sourceNodeId === undefined ? '' : '?node=' + encodeURIComponent(sourceNodeId)));
                      }}
                    >
                      {r}
                    </Chip>
                  ))}
                </div>
              )}
              <Button variant="primary" className="mt-5 w-full" icon={<Icon name="arrow-down" size={15} />} onClick={drillDown}>
                作为关键词下钻
              </Button>
            </Card>
          </aside>
        </div>
      ) : null}
    </div>
  );
}
