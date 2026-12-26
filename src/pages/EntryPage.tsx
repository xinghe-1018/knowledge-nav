import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { TextInput, TextArea } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { MasteryDot } from '@/components/ui/MasteryDot';
import { LoadingState, EmptyState, ErrorState } from '@/components/ui/StateViews';
import { useTask } from '@/lib/useTask';
import { findLastLearningPoint } from '@/services/lastLearningPoint';
import { DEMO_SELF_REPORT, DIRECTION_BATCH_COUNT, DIRECTION_POOL, directionBatch } from '@/lib/demo';
import { FloatingDetailWindow, type FloatingDetailSpec } from '@/components/floating/FloatingDetailWindow';
import { TargetPicker } from '@/components/entry/TargetPicker';
import { TargetConfirm } from '@/components/entry/TargetConfirm';
import { resolveConceptNodeWithAliases } from '@/services/identity';
import { openTermDetail } from '@/services/viewNavigator';
import {
  findExistingTarget,
  inferTargetKind,
  openTarget,
  parentTokenForLabel,
  readTargetParent,
  TARGET_PARENT_POOL_PREFIX,
  writeTargetParent,
  type TargetKind,
  type TargetSuggestion,
} from '@/services/targetEntry';
import { entryRefreshShortcut, generateSubDirections } from '@/services/directionEngine';
import type { SubDirectionBatch } from '@/services/directionEngine';
import { LlmError } from '@/services/llm';
import { clearEntryDraft, readEntryDraft, saveEntryDraft } from '@/lib/entryDraft';
import { scrollBehavior } from '@/lib/motion';
import type { IconName } from '@/components/ui/Icon';

/** 方向胶囊图标：按学科给一枚营地路标（未知方向兜底 compass）。 */
function directionIcon(label: string): IconName {
  const map: Array<[RegExp, IconName]> = [
    [/计算机|软件|编程|人工智能/, 'code'],
    [/数学|代数|几何/, 'sigma'],
    [/物理/, 'atom'],
    [/化学/, 'flask'],
    [/生物|医学|生态/, 'leaf'],
    [/历史|考古/, 'scroll'],
    [/地理|地球|环境/, 'globe'],
    [/经济|金融|商业/, 'chart'],
    [/心理|认知/, 'heart'],
    [/哲学|逻辑/, 'book'],
    [/语言|文学|写作/, 'message'],
    [/艺术|设计|音乐/, 'palette'],
  ];
  for (const [re, icon] of map) if (re.test(label)) return icon;
  return 'compass';
}
import { useSettingsStore } from '@/stores/settingsStore';
import { useCognitionStore } from '@/stores/cognitionStore';
import { MASTERY_LABEL } from '@/components/ui/MasteryDot';

const LOOP = [
  { icon: 'gauge', label: '诊断边界' },
  { icon: 'compass', label: '选关键词' },
  { icon: 'book', label: '下钻 / 发散' },
  { icon: 'check', label: '标记掌握' },
  { icon: 'network', label: '个人谱系' },
] as const;

/** 第 1 步内：子方向层（T1 + 换一批，OUTLINE-M10 §3.4）。状态由 EntryPage 驱动，这里只管渲染。 */
function SubDirections({
  direction, batch, batchIndex, loading, error, onPick, onRefresh, onRetry, onBack,
}: {
  direction: string;
  batch: SubDirectionBatch | null;
  batchIndex: number;
  loading: boolean;
  error: string | null;
  seenCount: number;
  onPick: (label: string) => void;
  onRefresh: () => void;
  onRetry: () => void;
  onBack: () => void;
}) {
  if (error) {
    return <ErrorState description={error} onRetry={onRetry} />;
  }
  if (batch === null) return <LoadingState label={'正在细分「' + direction + '」…'} />;
  if (batch.exhausted) {
    return (
      <EmptyState
        icon="signpost"
        title={'「' + direction + '」的真实子方向已经看遍了'}
        action={<Button size="sm" variant="secondary" icon={<Icon name="arrow-left" size={14} />} onClick={onBack}>看回上一批</Button>}
      />
    );
  }
  if (batch.output.leaf || batch.output.subDirections.length === 0) {
    return (
      <EmptyState
        icon="check"
        title={'「' + direction + '」已到合适粒度'}
        action={batchIndex > 0 ? <Button size="sm" variant="ghost" icon={<Icon name="arrow-left" size={14} />} onClick={onBack}>看回上一批</Button> : undefined}
      />
    );
  }
  return (
    <div>
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-bold text-muted">子方向 · 第 {batchIndex + 1} 批</span>
        <Button
          size="sm"
          variant="ghost"
          icon={<Icon name="refresh" size={14} />}
          loading={loading}
          onClick={onRefresh}
          title="整批换（R）· 会重新调用模型，消耗 token"
        >
          换一批
        </Button>
      </div>
      <div key={batchIndex} className="kn-stagger flex flex-wrap gap-2">
        {batch.output.subDirections.map((s) => (
          <Chip key={s.canonicalKey} icon={<Icon name="signpost" size={14} />} onClick={() => onPick(s.label)} title={s.summary}>
            {s.label}
          </Chip>
        ))}
      </div>
    </div>
  );
}

/** 方向详情门（用户 m01661）：点方向胶囊先出 T11 详细说明，确认后才进路径；只读预览不写认知状态。 */
function DirectionDetail({
  label, path, depth, onConfirm, onCancel,
}: {
  label: string;
  path: string[];
  depth: number;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { data, loading, error, reload } = useTask(
    'T11',
    { label, path: path.join('/'), depth },
    'detail-' + label + '-' + depth + '-' + path.join('/'),
  );
  return (
    <div role="region" aria-label={'方向详情：' + label} className="mt-4">
      <Card className="peel-in">
        <div className="flex flex-wrap items-center gap-2">
          <Icon name={directionIcon(label)} size={16} className="text-accent" />
          <h3 className="text-base font-extrabold text-ink">{label}</h3>
          <Badge tone="accent" icon={<Icon name="scroll" size={12} />}>方向详情</Badge>
        </div>
        {loading ? <LoadingState label={'正在看「' + label + '」的详细说明…'} /> : null}
        {error ? <ErrorState description={error} onRetry={reload} /> : null}
        {data && !loading ? (
          <div>
            <p className="mt-2 text-[15px] leading-7 text-ink-soft">{data.overview}</p>
            <p className="mb-1.5 mt-3 text-xs font-bold text-muted">你会碰到</p>
            <ul className="space-y-1.5">
              {data.coverage.map((c) => (
                <li key={c} className="flex items-start gap-2 rounded-lg border-2 border-line bg-sunken px-3 py-1.5 text-sm text-ink-soft">
                  <Icon name="footprints" size={14} className="mt-1 shrink-0 text-teal" />
                  {c}
                </li>
              ))}
            </ul>
            {data.prerequisites.length > 0 ? (
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-bold text-muted">建议前置</span>
                {data.prerequisites.map((p) => (
                  <Badge key={p} tone="outline" icon={<Icon name="signpost" size={12} />}>{p}</Badge>
                ))}
              </div>
            ) : null}
            <p className="mb-1.5 mt-3 text-xs font-bold text-muted">打完这关你能</p>
            <ul className="space-y-1.5">
              {data.outcomes.map((o) => (
                <li key={o} className="flex items-start gap-2 text-sm text-ink-soft">
                  <Icon name="check" size={14} className="mt-1 shrink-0 text-success" />
                  {o}
                </li>
              ))}
            </ul>
            <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-3">
              <Button variant="primary" icon={<Icon name="check" size={15} />} onClick={onConfirm}>确认选这个方向</Button>
              <Button variant="ghost" onClick={onCancel}>换一个</Button>
            </div>
          </div>
        ) : null}
      </Card>
    </div>
  );
}

/** 入口向导步骤指示器：每一步分开，何时进下一步由用户点按决定。 */
function WizardSteps({ step, onBack }: { step: 1 | 2; onBack: () => void }) {
  const items = [
    { n: 1 as const, label: '选方向' },
    { n: 2 as const, label: '诊断知识边界' },
  ];
  return (
    <ol className="mb-5 flex flex-wrap items-center gap-x-2 gap-y-3">
      {items.map((s, i) => {
        const active = step === s.n;
        const done = step > s.n;
        return (
          <li key={s.n} className="flex items-center gap-2">
            <button
              type="button"
              onClick={done ? onBack : undefined}
              disabled={!done}
              aria-current={active ? 'step' : undefined}
              className={[
                'inline-flex items-center gap-2.5 rounded-lg border px-3.5 py-2 text-left transition-colors',
                active ? 'border-accent-line bg-accent-soft' : done ? 'border-line bg-surface hover:bg-sunken' : 'border-line bg-surface opacity-60',
                done ? 'cursor-pointer' : 'cursor-default',
              ].join(' ')}
            >
              <span className={[
                'flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                active ? 'bg-accent text-on-solid' : done ? 'bg-success-soft text-success' : 'bg-sunken text-muted',
              ].join(' ')}>
                {done ? <Icon name="check" size={13} /> : s.n}
              </span>
              <span className={['text-sm font-medium', active ? 'text-accent-hover' : 'text-ink'].join(' ')}>{s.label}</span>
            </button>
            {i < items.length - 1 ? <Icon name="chevron-right" size={16} className="text-line-strong" /> : null}
          </li>
        );
      })}
    </ol>
  );
}

const EMPTY_HISTORY: string[][] = [];

export function EntryPage() {
  const navigate = useNavigate();
  // 从确认屏 Back 会卸载本页；sessionStorage 里的同标签页草稿让方向和原文还在。
  const [initialDraft] = useState(readEntryDraft);
  const [step, setStep] = useState<1 | 2>(initialDraft?.step ?? 1);
  const [path, setPath] = useState<string[]>(initialDraft?.path ?? []);
  const [custom, setCustom] = useState('');
  const [pending, setPending] = useState<{ label: string; kind: 'top' | 'sub' | 'custom' } | null>(null);
  const [report, setReport] = useState(initialDraft?.report ?? '');
  const [reportError, setReportError] = useState<string | null>(null);

  useEffect(() => {
    if (step === 1 && path.length === 0 && report.length === 0) clearEntryDraft();
    else saveEntryDraft({ step, path, report });
  }, [step, path, report]);

  // ── M13 定向直达（OUTLINE-M13）──
  const entryDirectEnabled = useSettingsStore((s) => s.entryDirectEnabled);
  /** 确认门状态：只读判断「学过没有」在 TargetConfirm；落库在 confirmTarget → openTarget。 */
  const [targetPending, setTargetPending] = useState<{ label: string; kind: TargetKind; parentNodeId: string } | null>(null);
  const [targetBusy, setTargetBusy] = useState(false);
  const [targetError, setTargetError] = useState<string | null>(null);
  /** 定向直达里点术语联想 → 简介悬浮窗（不建节点、不压栈）。 */
  const [termSpec, setTermSpec] = useState<FloatingDetailSpec | null>(null);

  const direction = path.length ? path[path.length - 1] : '';
  const q = encodeURIComponent(direction);
  const pathQ = encodeURIComponent(path.join('/'));

  // ── M10.4 换一批（OUTLINE-M10 §3.3 / §3.4）──
  // 顶层走 36 个真学科池轮换（零 token）；子方向层走 T1 换批 + H5 同款交集护栏。
  const maxDepth = useSettingsStore((s) => s.directionMaxDepth);
  const [topBatch, setTopBatch] = useState(0);
  // 按层（方向 + 深度）存批号与已看 label：回上层再下钻不会被别的层串味
  const [subIndex, setSubIndex] = useState<Record<string, number>>({});
  const [subHistory, setSubHistory] = useState<Record<string, string[][]>>({});
  const [subBatch, setSubBatch] = useState<SubDirectionBatch | null>(null);
  const [subLoading, setSubLoading] = useState(false);
  const [subError, setSubError] = useState<string | null>(null);
  const [subNonce, setSubNonce] = useState(0);

  const depth = path.length - 1;
  const levelKey = direction + '|' + depth;
  const levelIndex = subIndex[levelKey] ?? 0;
  const levelHistory = subHistory[levelKey] ?? EMPTY_HISTORY;

  const refreshTop = useCallback(() => setTopBatch((n) => n + 1), []);

  const refreshSub = useCallback(() => {
    // 没有可见批（首批还没回来 / 模型说 leaf）时不换，避免空转再烧一次 token。
    if (subBatch === null || subBatch.exhausted || subBatch.shownLabels.length === 0) return;
    const shown = subBatch.shownLabels;
    setSubBatch(null);
    setSubHistory((prev) => ({ ...prev, [levelKey]: [...(prev[levelKey] ?? []), shown] }));
    setSubIndex((prev) => ({ ...prev, [levelKey]: (prev[levelKey] ?? 0) + 1 }));
  }, [subBatch, levelKey]);

  const goBackBatch = useCallback(() => {
    setSubBatch(null);
    setSubHistory((prev) => {
      const history = prev[levelKey] ?? [];
      if (history.length === 0) return prev;
      return { ...prev, [levelKey]: history.slice(0, -1) };
    });
    setSubIndex((prev) => ({ ...prev, [levelKey]: Math.max(0, (prev[levelKey] ?? 0) - 1) }));
  }, [levelKey]);

  const retrySub = useCallback(() => {
    setSubError(null);
    setSubNonce((n) => n + 1);
  }, []);

  // 子方向层取数：方向 / 深度 / 批号变了就重取；首批 exclude 为空且不传 previous，
  // 与施工前行为完全一致（§3.4.5 第 1 条）。
  useEffect(() => {
    if (path.length === 0) {
      setSubBatch(null);
      setSubError(null);
      setSubLoading(false);
      return;
    }
    const controller = new AbortController();
    let alive = true;
    setSubLoading(true);
    setSubError(null);
    generateSubDirections({
      direction,
      depth: path.length - 1,
      maxDepth,
      refreshIndex: levelIndex,
      excludeLabels: levelHistory.flat(),
      previousLabels: levelHistory.length > 0 ? levelHistory[levelHistory.length - 1] : undefined,
      signal: controller.signal,
    })
      .then((next) => {
        if (alive) setSubBatch(next);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        if (err instanceof LlmError && err.code === 'aborted') return;
        setSubError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (alive) setSubLoading(false);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [path.length, direction, maxDepth, levelIndex, levelHistory, subNonce]);

  // R 快捷键：子方向层换批（顶层则换顶层批次）。焦点在输入框 / 文本域 / contentEditable 时不触发。
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const typing = target !== null
        && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
      const action = entryRefreshShortcut({ key: event.key, step, hasDirection: path.length > 0, typing });
      if (action === 'top') {
        event.preventDefault();
        refreshTop();
        return;
      }
      if (action === 'sub' && !subLoading && subBatch !== null && !subBatch.exhausted) {
        event.preventDefault();
        refreshSub();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [step, path.length, subLoading, subBatch, refreshTop, refreshSub]);

  // 「继续上次学习」取真实工作副本：最近一次打开过的节点。
  // 口径与知识树的「回到上次学习点」共用一份（m07036：findLastLearningPoint），避免两处算出不同的点。
  const nodes = useCognitionStore((s) => s.nodes);
  const states = useCognitionStore((s) => s.states);
  const lastVisited = useMemo(() => findLastLearningPoint(nodes, states), [nodes, states]);
  const lastNode = lastVisited === null ? undefined : nodes[lastVisited.nodeId];
  const lastState = lastVisited === null ? undefined : states[lastVisited.nodeId];

  // ── M13 定向直达：确认门 → openTarget → /node/:id?via=direct ──
  /**
   * 归属方向默认值（D7）：① 向导已选路径的末节点（存在用节点 id，否则用方向池前缀，确认时再建）
   * → ② 上次定向选过的归属（localStorage kn:target-parent）→ ③ 不指定。
   */
  const resolveDefaultParent = useCallback((): string => {
    if (path.length > 0) return parentTokenForLabel(path[path.length - 1]!, nodes);
    const saved = readTargetParent();
    if (saved.length === 0) return '';
    if (saved.startsWith(TARGET_PARENT_POOL_PREFIX)) return saved;
    return nodes[saved] !== undefined ? saved : '';
  }, [path, nodes]);

  const openTargetConfirm = (label: string, kind: TargetKind) => {
    setTargetError(null);
    setTargetPending({ label, kind, parentNodeId: resolveDefaultParent() });
  };

  /** 选中一条联想：术语只开简介窗（D8，不建节点）；方向/知识点进确认门。 */
  const handlePickTarget = (suggestion: TargetSuggestion) => {
    if (suggestion.kind === 'term') {
      setTermSpec({
        kind: 'term',
        termKey: suggestion.termKey ?? suggestion.label,
        label: suggestion.label,
        context: '知识导航',
        tab: 'brief',
      });
      return;
    }
    openTargetConfirm(suggestion.label, suggestion.kind === 'direction' ? 'direction' : 'concept');
  };

  /** M13.4：第 1 步 footer 的「直接学这个方向」旁路（继承已选路径与上一级归属）。 */
  const openDirectionDirect = () => {
    if (path.length === 0) return;
    const last = path[path.length - 1]!;
    const existing = findExistingTarget(last, nodes);
    const kind: TargetKind = existing === undefined
      ? 'direction'
      : existing.kind === 'direction' ? 'direction' : 'concept';
    const parentNodeId = path.length > 1 ? parentTokenForLabel(path[path.length - 2]!, nodes) : '';
    setTargetError(null);
    setTargetPending({ label: last, kind, parentNodeId });
  };

  const cancelTarget = () => {
    setTargetPending(null);
    setTargetError(null);
  };

  /** 确认门 · 直接开始学：池里的归属方向先落成节点，再 openTarget；成功后带 ?via=direct 进内容页。 */
  const confirmTarget = async () => {
    if (targetPending === null || targetBusy) return;
    setTargetBusy(true);
    setTargetError(null);
    try {
      const token = targetPending.parentNodeId;
      let parentNodeId: string | undefined;
      if (token.length > 0) {
        if (token.startsWith(TARGET_PARENT_POOL_PREFIX)) {
          const parentLabel = token.slice(TARGET_PARENT_POOL_PREFIX.length);
          const parent = await resolveConceptNodeWithAliases({ label: parentLabel, granularity: 0 });
          parentNodeId = parent.nodeId;
        } else if (nodes[token] !== undefined) {
          parentNodeId = token;
        }
      }
      const result = await openTarget({
        label: targetPending.label,
        kind: targetPending.kind,
        ...(parentNodeId === undefined ? {} : { parentNodeId }),
      });
      if (token.length > 0) writeTargetParent(token);
      setTargetPending(null);
      navigate('/node/' + encodeURIComponent(result.nodeId) + '?via=direct');
    } catch (caught) {
      setTargetError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setTargetBusy(false);
    }
  };

  /**
   * 确认门 · 先诊断边界：知识点以归属方向为基准，方向就以自己为基准；无归属用 label 自身。
   * URL 复用 goDirectQuiz 的口径（direction / entry=direct / path）。
   */
  const diagnoseTarget = () => {
    if (targetPending === null) return;
    const token = targetPending.parentNodeId;
    let base: string;
    if (targetPending.kind === 'direction') {
      base = targetPending.label;
    } else if (token.length > 0) {
      base = token.startsWith(TARGET_PARENT_POOL_PREFIX)
        ? token.slice(TARGET_PARENT_POOL_PREFIX.length)
        : (nodes[token]?.label ?? targetPending.label);
    } else {
      base = targetPending.label;
    }
    const q = encodeURIComponent(base);
    navigate('/quiz?direction=' + q + '&entry=direct&path=' + q);
  };

  // 确认门出现时滚进视口（从 footer「直接学这个方向」打开时它在上面，避免用户找不到）。
  const hasTargetPending = targetPending !== null;
  useEffect(() => {
    if (!hasTargetPending) return;
    document.querySelector('[data-target-confirm]')?.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
  }, [hasTargetPending]);

  // 详情门：点胶囊只开详情，确认后才写路径（认知状态仍只在测量/标记时写）
  const pickTop = (d: string) => { setPending({ label: d, kind: 'top' }); };
  const pickSub = (label: string) => { setPending({ label, kind: 'sub' }); };
  const enterCustom = () => { const c = custom.trim(); if (c) setPending({ label: c, kind: 'custom' }); };
  const confirmPending = () => {
    if (pending === null) return;
    const { label, kind } = pending;
    if (kind === 'top') setPath([label]);
    else setPath((p) => [...p, label]);
    setCustom('');
    setPending(null);
  };
  // 自述原文随路由 state 传给确认屏（不进 URL，避免长文本/敏感内容落在地址栏与历史里）
  const goSelfReport = () => {
    if (!direction) return;
    const text = report.trim();
    if (text.length < 4) {
      setReportError('先写下至少 4 个字的自述；不想写的话，可以直接跳过自述开始小测。');
      const field = document.getElementById('entry-self-report');
      if (field instanceof HTMLTextAreaElement) field.focus();
      return;
    }
    setReportError(null);
    navigate('/onboarding?direction=' + q + '&path=' + pathQ, { state: { rawText: text } });
  };
  const goDirectQuiz = () => { if (direction) navigate('/quiz?direction=' + q + '&entry=direct&path=' + pathQ); };

  return (
    <div>
      <PageHeader
        eyebrow="知识导航"
        title="入口"
      />

      <WizardSteps step={step} onBack={() => setStep(1)} />

      {step === 1 ? (
        <Card key="entry-step-1" className="peel-in">
          <div className="mb-1 flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold">第 1 步 · 选方向</h2>
            {direction ? <Badge tone="accent" icon={<Icon name="compass" size={12} />}>{direction}</Badge> : null}
          </div>

          {/* 方向面包屑：只在进入某个方向后出现；根层已由下方「全部方向 · 第 N / 3 批」交代上下文（m14372） */}
          {path.length > 0 ? (
            <nav aria-label="方向路径" className="mb-4 flex flex-wrap items-center gap-1 text-sm">
              <button type="button" onClick={() => { setPath([]); setPending(null); }} className="rounded px-1.5 py-0.5 text-muted hover:bg-sunken">
                全部方向
              </button>
              {path.map((p, i) => (
                <span key={p + i} className="flex items-center gap-1">
                  <Icon name="chevron-right" size={14} className="text-line-strong" />
                  <button type="button" onClick={() => { setPath((prev) => prev.slice(0, i + 1)); setPending(null); }} className={['rounded px-1.5 py-0.5 hover:bg-sunken', i === path.length - 1 ? 'font-medium text-ink' : 'text-muted'].join(' ')}>
                    {p}
                  </button>
                </span>
              ))}
            </nav>
          ) : null}

          {path.length === 0 ? (
            <div className="mt-3">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-muted">
                  全部方向 · 第 {(topBatch % DIRECTION_BATCH_COUNT) + 1} / {DIRECTION_BATCH_COUNT} 批
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Icon name="refresh" size={14} />}
                  onClick={refreshTop}
                  title="换一批方向（R）· 从 36 个真学科里轮换，不消耗 token"
                >
                  换一批
                </Button>
              </div>
              <div key={topBatch} className="kn-stagger flex flex-wrap gap-2">
                {directionBatch(topBatch).map((d) => (
                  <Chip key={d} icon={<Icon name={directionIcon(d)} size={14} />} onClick={() => pickTop(d)}>{d}</Chip>
                ))}
              </div>
            </div>
          ) : (
            <SubDirections
              direction={direction}
              batch={subBatch}
              batchIndex={levelIndex}
              loading={subLoading}
              error={subError}
              seenCount={levelHistory.flat().length}
              onPick={pickSub}
              onRefresh={refreshSub}
              onRetry={retrySub}
              onBack={goBackBatch}
            />
          )}

          {pending ? (
            <DirectionDetail
              label={pending.label}
              path={pending.kind === 'top' ? [] : path}
              depth={pending.kind === 'top' ? 0 : path.length}
              onConfirm={confirmPending}
              onCancel={() => setPending(null)}
            />
          ) : null}

          <div className="relative mt-5">
            <Icon name="search" size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <TextInput
              className="pl-9"
              placeholder={path.length === 0 ? '自定义方向，如「强化学习」' : '或在「' + direction + '」下输入自定义子方向'}
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') enterCustom(); }}
              aria-label="自定义方向"
            />
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
            <span className="text-sm text-muted">
              {direction ? <>已选到 <span className="font-medium text-ink">{path.join(' / ')}</span></> : '尚未选择方向'}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {/* M13.4：不想细分也不想先测？继承已选路径直接学这个方向（跳过小测仍保留补测入口，H16）。 */}
              {entryDirectEnabled && direction ? (
                <Button
                  variant="secondary"
                  icon={<Icon name="signpost" size={15} />}
                  onClick={openDirectionDirect}
                  title="跳过小测，直接学这个方向（之后仍可补一次边界诊断）"
                >
                  直接学这个方向
                </Button>
              ) : null}
              <Button variant="primary" icon={<Icon name="chevron-right" size={16} />} onClick={() => setStep(2)} disabled={!direction}>
                下一步 · 诊断知识边界
              </Button>
            </div>
          </div>
        </Card>
      ) : (
        <Card key="entry-step-2" className="peel-in flex flex-col">
          <div className="mb-1 flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold">第 2 步 · 诊断知识边界</h2>
            <Button size="sm" variant="ghost" icon={<Icon name="arrow-left" size={14} />} onClick={() => setStep(1)}>上一步</Button>
          </div>
          <div className="mb-4 flex flex-wrap items-center gap-2 rounded-md bg-sunken px-3 py-2 text-sm">
            <Icon name="compass" size={15} className="text-accent" />
            <span className="text-muted">基准方向：</span>
            <span className="font-medium text-ink">{path.join(' / ')}</span>
          </div>

          {/* A · 自述 */}
          <div className="rounded-md border border-line p-3.5">
            <div className="mb-2 flex items-center gap-2">
              <Badge tone="neutral">A</Badge>
              <span className="text-sm font-medium text-ink">自述印象</span>
            </div>
            <TextArea
              className="min-h-28"
              id="entry-self-report"
              placeholder={'例如：我对「' + direction + '」看过一些科普视频，但数学基础比较模糊……'}
              value={report}
              onChange={(e) => { setReport(e.target.value); if (reportError) setReportError(null); }}
              aria-label="自述印象"
              aria-invalid={reportError ? true : undefined}
              aria-describedby="entry-self-report-hint"
            />
            {reportError ? (
              <p id="entry-self-report-hint" role="alert" className="mt-2 text-xs text-danger">{reportError}</p>
            ) : (
              <p id="entry-self-report-hint" className="mt-2 text-xs text-muted">至少写 4 个字；也可以跳过自述，直接小测。</p>
            )}
            <div className="mt-2 flex items-center justify-between gap-2">
              <button type="button" className="text-xs text-muted underline-offset-2 hover:text-accent hover:underline" onClick={() => setReport(DEMO_SELF_REPORT)}>
                用示例填充
              </button>
              <span className="text-xs tabular-nums text-muted">{report.length} 字</span>
            </div>
            <Button variant="primary" className="mt-3 w-full" icon={<Icon name="message" size={16} />} onClick={goSelfReport} disabled={!direction}>
              进入自述确认
            </Button>
          </div>

          <div className="my-3.5 flex items-center gap-3 text-xs text-muted">
            <span className="h-px flex-1 bg-line" />或<span className="h-px flex-1 bg-line" />
          </div>

          {/* B · 直接小测 */}
          <div className="rounded-md border border-line p-3.5">
            <div className="mb-2 flex items-center gap-2">
              <Badge tone="neutral">B</Badge>
              <span className="text-sm font-medium text-ink">直接小测</span>
            </div>
            <Button variant="secondary" className="w-full" icon={<Icon name="gauge" size={16} />} onClick={goDirectQuiz} disabled={!direction}>
              跳过自述，直接小测
            </Button>
          </div>
        </Card>
      )}

      {/* M13 定向直达（D2）：放在方向选择下面，用「或」提示它是另一条路——不选它就照原向导走（m14443）。 */}
      {step === 1 && entryDirectEnabled ? (
        <>
          <div className="my-3.5 flex items-center gap-3 text-xs text-muted">
            <span className="h-px flex-1 bg-line" />或<span className="h-px flex-1 bg-line" />
          </div>
          {/* M13 确认门（D4）：复用判断 / 新建确认 / 粒度 / 归属 / 先诊断边界。 */}
          <TargetPicker
            onPick={handlePickTarget}
            onDirect={(label) => openTargetConfirm(label, inferTargetKind(label, nodes, DIRECTION_POOL))}
          />
          {targetPending !== null ? (
            <TargetConfirm
              label={targetPending.label}
              kind={targetPending.kind}
              parentNodeId={targetPending.parentNodeId}
              onKindChange={(kind) => setTargetPending((prev) => (prev === null ? prev : { ...prev, kind }))}
              onParentChange={(parentNodeId) => setTargetPending((prev) => (prev === null ? prev : { ...prev, parentNodeId }))}
              onConfirm={() => { void confirmTarget(); }}
              onDiagnose={diagnoseTarget}
              onCancel={cancelTarget}
              busy={targetBusy}
              error={targetError}
            />
          ) : null}
        </>
      ) : null}

      {/* 底部：继续上次 / 导入 / 设置 */}
      <div className="mt-5 grid gap-5 sm:grid-cols-[1.4fr_1fr]">
        <Card interactive className="flex items-center gap-4">
          <MasteryDot mastery={lastState?.mastery ?? 'unknown'} size={12} />
          <div className="min-w-0 flex-1">
            <p className="text-xs text-muted">继续上次学习</p>
            <p className="truncate text-sm font-medium text-ink">{lastNode?.label ?? '还没有浏览记录'}</p>
          </div>
          {lastNode ? (
            <>
              <Badge tone="neutral">粒度 {lastNode.granularity}</Badge>
              <Badge tone="outline">{MASTERY_LABEL[lastState?.mastery ?? 'unknown']}</Badge>
              <Button size="sm" variant="secondary" icon={<Icon name="chevron-right" size={14} />} onClick={() => navigate('/node/' + encodeURIComponent(lastNode.id))}>
                继续
              </Button>
            </>
          ) : (
            <Button size="sm" variant="secondary" disabled icon={<Icon name="chevron-right" size={14} />}>
              继续
            </Button>
          )}
        </Card>
        <Card className="flex items-center justify-between gap-3">
          <Button size="sm" variant="ghost" icon={<Icon name="upload" size={15} />} onClick={() => navigate('/settings#data')} title="在设置页导入工作副本">
            导入文件
          </Button>
          <Button size="sm" variant="ghost" icon={<Icon name="settings" size={15} />} onClick={() => navigate('/settings')}>
            设置
          </Button>
        </Card>
      </div>

      {/* 核心循环示意（§9.1 空态说明）：默认收起，把首屏留给当前动作；内容与入口都保留。 */}
      <details className="mt-5 text-sm">
        <summary className="w-fit cursor-pointer select-none rounded-md px-1 py-1 text-muted underline-offset-4 hover:text-ink hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
          了解学习循环
        </summary>
        <Card flush className="mt-2 overflow-hidden">
          <div className="flex flex-wrap items-center gap-x-1 gap-y-3 px-5 py-4">
            {LOOP.map((s, i) => (
              <div key={s.label} className="flex items-center gap-1">
                <span className="inline-flex items-center gap-2 rounded-md bg-sunken px-3 py-1.5 text-sm text-ink-soft">
                  <Icon name={s.icon} size={15} className="text-accent" />
                  {s.label}
                </span>
                {i < LOOP.length - 1 ? <Icon name="chevron-right" size={15} className="text-line-strong" /> : null}
              </div>
            ))}
          </div>
        </Card>
      </details>

      {/* 定向直达里点术语联想 → 简介悬浮窗（不建节点、不压栈；详解/在新页打开走 /term）。 */}
      {termSpec !== null ? (
        <FloatingDetailWindow
          spec={termSpec}
          stackIndex={0}
          onClose={() => setTermSpec(null)}
          onOpenPage={(spec) => {
            setTermSpec(null);
            if (spec.kind === 'term') {
              openTermDetail(spec.termKey, spec.termKey);
              navigate('/term/' + encodeURIComponent(spec.termKey));
            } else {
              navigate('/node/' + encodeURIComponent(spec.nodeId));
            }
          }}
          onOpenTerm={(key, context) => setTermSpec({ kind: 'term', termKey: key, label: key, context, tab: 'brief' })}
          onOpenConcept={(_canonicalKey, label) => {
            void resolveConceptNodeWithAliases({ label, granularity: 2 }).then((result) => {
              setTermSpec({ kind: 'concept', nodeId: result.nodeId, label });
            });
          }}
        />
      ) : null}
    </div>
  );
}
