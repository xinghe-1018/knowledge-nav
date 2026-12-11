/**
 * 术语库（2026-12-09 m05020 用户：「把术语按照学科归类一下放在另一个界面」）。
 *
 * 这里只做三件事：
 * ① 从节点正文标记 + 已打开记录里把术语收齐（termIndex.buildTermIndex）；
 * ② 按学科分组展示（学科来自 subjects.ts，学科之间共用的术语会在各学科下都出现）；
 * ③ 点一条术语进 /term/:key（视图栈照常压栈，回退回到这里或来源页，H6/H9）。
 * 术语不在知识树里出现，也不写认知状态。
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { Badge } from '@/components/ui/Badge';
import { Icon } from '@/components/ui/Icon';
import { TextInput } from '@/components/ui/Field';
import { EmptyState } from '@/components/ui/StateViews';
import { Button } from '@/components/ui/Button';
import { useCognitionStore } from '@/stores/cognitionStore';
import type { TermEntry, TermIndex } from '@/services/termIndex';
import { getRetrievalBackend, nextRequestId } from '@/services/retrieval';
import { openTermDetail } from '@/services/viewNavigator';
import { DifficultyMeter } from '@/components/ui/DifficultyMeter';
import { DIFFICULTY_META } from '@/services/difficulty';

const UNCLASSIFIED = "__unclassified__";

/** 空索引（请求还没回来时先用它渲染页头，别让「0 个术语」闪一下）。 */
const EMPTY_INDEX: TermIndex = { groups: [], total: 0 };

/**
 * 术语索引的模块级缓存（M11.4）：store 的 nodes/edges/states 是不可变替换的，
 * 同一批引用再次进页面就直接复用上次结果，不必再往 Worker 搬一遍。
 */
let termIndexCache: { nodes: unknown; edges: unknown; states: unknown; index: TermIndex } | null = null;

export function TermsPage() {
  const navigate = useNavigate();
  const nodes = useCognitionStore((s) => s.nodes);
  const edges = useCognitionStore((s) => s.edges);
  const states = useCognitionStore((s) => s.states);
  /** 术语索引（M11.4 起由检索后端构建，默认在 Worker 里算）。 */
  const [index, setIndex] = useState<TermIndex>(EMPTY_INDEX);
  const [indexReady, setIndexReady] = useState(false);

  useEffect(() => {
    if (termIndexCache !== null && termIndexCache.nodes === nodes && termIndexCache.edges === edges && termIndexCache.states === states) {
      setIndex(termIndexCache.index);
      setIndexReady(true);
      return undefined;
    }
    const controller = new AbortController();
    let disposed = false;
    const requestId = nextRequestId('terms');
    void getRetrievalBackend()
      .request({ kind: 'term-index', requestId, input: { nodes, edges, states } }, { signal: controller.signal })
      .then((response) => {
        if (disposed || !response.ok || response.kind !== 'term-index') return;
        termIndexCache = { nodes, edges, states, index: response.index };
        setIndex(response.index);
        setIndexReady(true);
      })
      .catch(() => {
        // 后端挂了也不该让术语库变白屏：保持上一次的索引（首次则空态）。
        if (!disposed) setIndexReady(true);
      });
    return () => { disposed = true; controller.abort(); };
  }, [nodes, edges, states]);

  const [query, setQuery] = useState("");
  const [subjectKey, setSubjectKey] = useState<string | undefined>(undefined);

  const visibleGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return index.groups
      .filter((group) => subjectKey === undefined || (group.subjectId ?? UNCLASSIFIED) === subjectKey)
      .map((group) => ({
        ...group,
        terms: q === "" ? group.terms : group.terms.filter((term) => term.label.toLowerCase().includes(q)),
      }))
      .filter((group) => group.terms.length > 0);
  }, [index, query, subjectKey]);

  const visibleCount = useMemo(
    () => visibleGroups.reduce((sum, group) => sum + group.terms.length, 0),
    [visibleGroups],
  );

  const openTerm = (term: TermEntry): void => {
    const sourceNodeId = term.nodeIds[0];
    openTermDetail(term.key, term.label, sourceNodeId);
    navigate(
      '/term/' +
        encodeURIComponent(term.key) +
        '?label=' +
        encodeURIComponent(term.label) +
        (sourceNodeId === undefined ? '' : '&node=' + encodeURIComponent(sourceNodeId)),
    );
  };

  return (
    <div>
      <PageHeader
        eyebrow="谱系"
        title="术语库"
        subtitle="正文里点过的、以及模型标记过的专业词都收在这里，按学科分组、组内由易到难排列；知识树里不再挂术语节点。"
        actions={<Badge tone="neutral">{index.total} 个术语</Badge>}
      />

      {!indexReady ? (
        <Card flush className="p-4 text-sm text-ink-soft" role="status" data-terms-pending="true">正在整理术语库…</Card>
      ) : index.total === 0 ? (
        <EmptyState
          icon="bookmark"
          title="术语库还是空的"
          description="打开几个节点、读一读正文，模型标记过的专业词和点开过的术语会自动收进来。"
          action={<Button variant="primary" icon={<Icon name="compass" size={15} />} onClick={() => navigate("/entry")}>去入口开始</Button>}
        />
      ) : (
        <>
          <Card flush className="mb-4 flex flex-wrap items-center gap-3 p-3">
            <div className="relative min-w-52 flex-1">
              <Icon name="search" size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <TextInput
                className="h-9 pl-9"
                placeholder="搜索术语"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="搜索术语"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="按学科筛选术语">
              <Chip selected={subjectKey === undefined} onClick={() => setSubjectKey(undefined)}>全部</Chip>
              {index.groups.map((group) => {
                const key = group.subjectId ?? UNCLASSIFIED;
                return (
                  <Chip key={key} selected={subjectKey === key} onClick={() => setSubjectKey(key)}>
                    {group.label}（{group.terms.length}）
                  </Chip>
                );
              })}
            </div>
            <span className="ml-auto text-[11px] text-muted">共 {visibleCount} 个术语</span>
          </Card>

          {visibleGroups.length === 0 ? (
            <Card flush className="p-6 text-center text-sm text-muted">没有匹配的术语，换个关键词试试。</Card>
          ) : (
            <div className="space-y-4">
              {visibleGroups.map((group) => (
                <Card key={group.subjectId ?? UNCLASSIFIED} className="p-4">
                  <div className="mb-3 flex items-center gap-2">
                    <span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent-soft text-accent-hover">
                      <Icon name="book" size={13} />
                    </span>
                    <h2 className="text-base font-semibold text-ink">{group.label}</h2>
                    <Badge tone="outline">{group.terms.length} 个</Badge>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {group.terms.map((term) => (
                      <button
                        key={term.label}
                        type="button"
                        onClick={() => openTerm(term)}
                        title={
                          '点开看这个术语的简介与详细解释' + (term.nodeIds.length > 1 ? ' · ' + term.nodeIds.length + ' 个知识点提到它' : '')}
                        
                        className="flex items-center gap-1.5 rounded-full border border-line bg-sunken px-3 py-1.5 text-sm text-ink-soft transition-colors hover:border-accent/40 hover:bg-accent-soft hover:text-accent-hover"
                      >
                        <Icon name="bookmark" size={12} className="shrink-0 text-muted" />
                        <span>{term.label}</span>
                        <span className="inline-flex items-center gap-1" title={'难度：' + DIFFICULTY_META[term.difficulty].label + '（' + term.difficulty + '/5）· 取提到它的知识点里最难的一个'}>
                          <DifficultyMeter level={term.difficulty} size="xs" />
                          <span className="text-[10px] text-muted">{DIFFICULTY_META[term.difficulty].short}</span>
                        </span>
                        {term.opened ? (
                          <span className="text-[10px] font-medium text-success" title="你已经打开看过">看过</span>
                        ) : null}
                        {term.nodeIds.length > 1 ? (
                          <span className="text-[10px] tabular-nums text-muted">{term.nodeIds.length} 处</span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                </Card>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
