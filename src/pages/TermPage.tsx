import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { Badge } from '@/components/ui/Badge';
import { Icon } from '@/components/ui/Icon';
import { MarkdownView } from '@/components/ui/MarkdownView';
import { TermPopover } from '@/components/TermPopover';
import { ContextMenu } from '@/components/floating/ContextMenu';
import { FloatingDetailWindow, type FloatingDetailSpec } from '@/components/floating/FloatingDetailWindow';
import { capWindows } from '@/components/floating/geometry';
import { ContentSkeleton } from '@/components/ui/Skeleton';
import { ErrorState } from '@/components/ui/StateViews';
import { useCognitionStore } from '@/stores/cognitionStore';
import { useViewStore } from '@/stores/viewStore';
import { useAppBack } from '@/lib/appNav';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { loadTermBrief, loadTermDetail, peekTermBrief } from '@/services/termLookup';
import { openNodeContent, openTermDetail } from '@/services/viewNavigator';
import { openKeyword } from '@/services/keywordNav';
import { toggleKeywordBookmark } from '@/services/bookmarks';
import { findExistingConcept, resolveConceptNodeWithAliases } from '@/services/identity';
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
  const edges = useCognitionStore((s) => s.edges);
  const states = useCognitionStore((s) => s.states);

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

  /**
   * M7.2：术语页里点术语只开简介弹窗（H8，不压栈）；
   * 由用户点「详细」才 openTermDetail + navigate（H9，压栈）。
   */
  const [popoverKey, setPopoverKey] = useState<string | null>(null);
  /** 右键术语胶囊（M8.1）：悬浮简介 / 悬浮详细。 */
  const [termMenu, setTermMenu] = useState<{ x: number; y: number; termKey: string } | null>(null);
  /** 悬浮详细窗（M8.1）：最多 3 个，不压栈。 */
  const [details, setDetails] = useState<Array<{ key: string; spec: FloatingDetailSpec }>>([]);
  /** M7.1③：术语页正文里点关键词的进行中/失败提示。 */
  const [kwOpening, setKwOpening] = useState<string | null>(null);
  const [kwError, setKwError] = useState<string | null>(null);
  /** 内联书签回执（收藏不建节点、不烧 token，H4）。 */
  const [kwNote, setKwNote] = useState<string | null>(null);
  /** 「作为关键词下钻」的忙碌/失败提示（M7.3 改为异步 identity 判定）。 */
  const [drillBusy, setDrillBusy] = useState(false);
  const [drillError, setDrillError] = useState<string | null>(null);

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
    const index = buildTermIndex({ nodes, edges, states });
    const key = canonicalKeyOf(displayLabel);
    for (const group of index.groups) {
      const hit = group.terms.find((term) => term.key === termKey || canonicalKeyOf(term.label) === key);
      if (hit !== undefined) return hit.difficulty;
    }
    return undefined;
  }, [nodes, edges, states, termKey, displayLabel]);

  const related = useMemo(() => {
    if (detail === null) return [];
    const { terms } = extractMarkerKeys(detail.markdown);
    return terms.filter((k) => k !== termKey && k !== canonicalKeyOf(termKey)).slice(0, 6);
  }, [detail, termKey]);

  /**
   * M7.1③：术语页点关键词时挂到谁下面——术语自己已有概念节点就用它当父，
   * 否则接到来源节点；两者都没有就不挂父（不造悬空引用）。
   */
  const kwParentNodeId = useMemo(() => {
    const own = findExistingConcept(termKey) ?? findExistingConcept(displayLabel);
    if (own?.nodeId !== undefined) return own.nodeId;
    return sourceNodeId;
  }, [nodes, termKey, displayLabel, sourceNodeId]);

  /** M7.2：点术语 = 先看简介（不压栈）；与 NodePage 的 onTermClick 同口径。 */
  const showTermBrief = (key: string) => {
    if (sourceNodeId !== undefined && nodes[sourceNodeId] !== undefined) {
      useCognitionStore.getState().recordTermOpen(sourceNodeId, key);
    }
    setPopoverKey(key);
  };

  /** M7.1③：术语正文里的 [[kw]] 胶囊——建点/复用（identity）+ 连父边 + 压栈，然后进节点页。 */
  const openKw = async (key: string, displayText?: string) => {
    if (kwOpening !== null) return;
    setKwOpening(key);
    setKwError(null);
    try {
      const result = await openKeyword({
        key,
        ...(displayText === undefined ? {} : { displayText }),
        ...(kwParentNodeId === undefined ? {} : { parentNodeId: kwParentNodeId }),
      });
      navigate('/node/' + encodeURIComponent(result.nodeId));
    } catch (caught) {
      setKwError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setKwOpening(null);
    }
  };

  /** 正文 [[kw]] 胶囊右半边的书签（不建节点）。 */
  const bookmarkKw = (key: string, displayText?: string) => {
    const label = displayText ?? key;
    const result = toggleKeywordBookmark(key, displayText);
    setKwNote(result.added ? '已收藏「' + label + '」。' : '已取消收藏「' + label + '」。');
  };

  /**
   * M7.3：下钻改走 identity（确定性归一 → 别名/判决缓存 → T9 软超时），
   * 同义术语（LLM vs 大语言模型）复用既有节点，不再白烧一次 T6。
   */
  const drillDown = async () => {
    if (drillBusy) return;
    setDrillBusy(true);
    setDrillError(null);
    try {
      const resolved = await resolveConceptNodeWithAliases({ label: termKey, granularity: 2 });
      openNodeContent(resolved.nodeId);
      navigate('/node/' + encodeURIComponent(resolved.nodeId));
    } catch (caught) {
      setDrillError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setDrillBusy(false);
    }
  };

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" icon={<Icon name="arrow-left" size={15} />} onClick={back}>
          {previousTermKey === undefined ? '回退到来源' : '返回上一个术语：' + previousTermKey}
        </Button>
      </div>

      <PageHeader eyebrow="术语" title={displayLabel} subtitle={brief ?? undefined} />

      {kwOpening !== null ? (
        <p className="mb-4 flex items-center gap-2 text-[13px] text-muted" role="status">
          <Icon name="loader" size={14} className="animate-spin" />
          正在打开「{kwOpening}」…
        </p>
      ) : null}
      {kwError !== null ? (
        <p className="mb-4 flex items-start gap-2 rounded-md border border-warning/30 bg-warning-soft px-3.5 py-2 text-[13px] leading-5 text-warning" role="alert">
          <Icon name="alert" size={14} className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1">这个关键词没打开：{kwError}</span>
          <button type="button" className="shrink-0 rounded px-1 text-muted hover:text-ink" onClick={() => setKwError(null)}>知道了</button>
        </p>
      ) : null}
      {kwNote !== null ? (
        <p className="mb-4 flex items-start gap-2 rounded-md border border-teal/30 bg-teal-soft px-3.5 py-2 text-[13px] leading-5 text-ink-soft" role="status">
          <Icon name="bookmark-check" size={14} className="mt-0.5 shrink-0 text-teal" />
          <span className="min-w-0 flex-1">{kwNote}</span>
          <button type="button" className="shrink-0 rounded px-1 text-muted hover:text-ink" onClick={() => setKwNote(null)}>知道了</button>
        </p>
      ) : null}
      {drillError !== null ? (
        <p className="mb-4 text-sm text-warning" role="alert">下钻没成功：{drillError}</p>
      ) : null}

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
              onTermClick={showTermBrief}
              onKwClick={openKw}
              onKwBookmark={bookmarkKw}
              onTermContextMenu={(key, x, y) => setTermMenu({ x, y, termKey: key })}
              parentNodeId={kwParentNodeId}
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
                      onClick={() => showTermBrief(r)}
                    >
                      {r}
                    </Chip>
                  ))}
                </div>
              )}
              <Button variant="primary" className="mt-5 w-full" icon={<Icon name="arrow-down" size={15} />} loading={drillBusy} onClick={() => void drillDown()}>
                作为关键词下钻
              </Button>
            </Card>
          </aside>
        </div>
      ) : null}

      {termMenu !== null ? (
        <ContextMenu
          x={termMenu.x}
          y={termMenu.y}
          onClose={() => setTermMenu(null)}
          items={[
            { id: 'brief', label: '悬浮简介', icon: 'book', onSelect: () => setPopoverKey(termMenu.termKey) },
            {
              id: 'detail',
              label: '悬浮详细',
              icon: 'layers',
              onSelect: () => {
                const key = termMenu.termKey;
                const itemKey = 'term:' + key;
                setDetails((list) => capWindows([...list.filter((entry) => entry.key !== itemKey), { key: itemKey, spec: { kind: 'term', termKey: key, label: key, context } }]));
              },
            },
          ]}
        />
      ) : null}
      {details.map((item, index) => (
        <FloatingDetailWindow
          key={item.key}
          spec={item.spec}
          stackIndex={index}
          onClose={() => setDetails((list) => list.filter((entry) => entry.key !== item.key))}
          onOpenPage={(spec) => {
            if (spec.kind === 'term') {
              openTermDetail(spec.termKey, spec.termKey, sourceNodeId);
              navigate('/term/' + encodeURIComponent(spec.termKey) + (sourceNodeId === undefined ? '' : '?node=' + encodeURIComponent(sourceNodeId)));
            } else {
              openNodeContent(spec.nodeId);
              navigate('/node/' + encodeURIComponent(spec.nodeId));
            }
          }}
          onOpenTerm={(key, ctx) => setDetails((list) => capWindows([...list.filter((entry) => entry.key !== 'term:' + key), { key: 'term:' + key, spec: { kind: 'term', termKey: key, label: key, context: ctx } }]))}
          onOpenConcept={(_canonicalKey, label) => { void resolveConceptNodeWithAliases({ label, granularity: 2 }).then((result) => setDetails((list) => capWindows([...list.filter((entry) => entry.key !== 'node:' + result.nodeId), { key: 'node:' + result.nodeId, spec: { kind: 'concept', nodeId: result.nodeId, label } }]))); }}
        />
      ))}
      {/* H8：术语简介弹窗不压栈；「详细」才 openTermDetail + 导航（H9）。 */}
      {popoverKey === null ? null : (
        <TermPopover
          termKey={popoverKey}
          context={context}
          onClose={() => setPopoverKey(null)}
          onOpenDetail={(nextKey) => {
            openTermDetail(nextKey, nextKey, sourceNodeId);
            navigate('/term/' + encodeURIComponent(nextKey) + (sourceNodeId === undefined ? '' : '?node=' + encodeURIComponent(sourceNodeId)));
          }}
        />
      )}
    </div>
  );
}
