import { useMemo, useState } from 'react';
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
import { PRESET_DIRECTIONS, DEMO_SELF_REPORT } from '@/lib/demo';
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

/** 第 1 步内：用 T1 方向分解把当前方向细分成子方向（mock 确定性）。 */
function SubDirections({ direction, depth, onPick }: { direction: string; depth: number; onPick: (label: string) => void }) {
  // maxDepth 影响 T1 输出（§6.7 护栏），必须进请求与内容键，否则改了设置也不会失效旧缓存
  const maxDepth = useSettingsStore((s) => s.directionMaxDepth);
  const { data, loading, error, reload } = useTask(
    'T1',
    { direction, depth, maxDepth },
    'dir-' + direction + '-' + depth + '-m' + maxDepth,
  );
  if (loading) return <LoadingState label={'正在细分「' + direction + '」…'} />;
  if (error) return <ErrorState description={error} onRetry={reload} hint="mock 模式下应始终可用，请重试。" />;
  if (!data || data.leaf || data.subDirections.length === 0) {
    return <EmptyState icon="check" title={'「' + direction + '」已到合适粒度'} description="方向细分到此为止（深度上限 / 无更细的真实子方向）。更细的关键词将在内容页 / 知识树中导航；可直接进入下一步。" />;
  }
  return (
    <div>
      <div className="kn-stagger flex flex-wrap gap-2">
        {data.subDirections.map((s) => (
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
        {error ? <ErrorState description={error} onRetry={reload} hint="mock 模式下应始终可用，请重试。" /> : null}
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
    { n: 1 as const, label: '选方向', desc: '可逐级细分' },
    { n: 2 as const, label: '诊断知识边界', desc: '自述或小测' },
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
                active ? 'bg-accent text-white' : done ? 'bg-success-soft text-success' : 'bg-sunken text-muted',
              ].join(' ')}>
                {done ? <Icon name="check" size={13} /> : s.n}
              </span>
              <span>
                <span className={['block text-sm font-medium', active ? 'text-accent-hover' : 'text-ink'].join(' ')}>{s.label}</span>
                <span className="block text-[11px] text-muted">{s.desc}</span>
              </span>
            </button>
            {i < items.length - 1 ? <Icon name="chevron-right" size={16} className="text-line-strong" /> : null}
          </li>
        );
      })}
    </ol>
  );
}

export function EntryPage() {
  const navigate = useNavigate();
  const [step, setStep] = useState<1 | 2>(1);
  const [path, setPath] = useState<string[]>([]);
  const [custom, setCustom] = useState('');
  const [pending, setPending] = useState<{ label: string; kind: 'top' | 'sub' | 'custom' } | null>(null);
  const [report, setReport] = useState('');

  const direction = path.length ? path[path.length - 1] : '';
  const q = encodeURIComponent(direction);
  const pathQ = encodeURIComponent(path.join('/'));

  // 「继续上次学习」取真实工作副本：最近一次打开过的节点。
  // 口径与知识树的「回到上次学习点」共用一份（m07036：findLastLearningPoint），避免两处算出不同的点。
  const nodes = useCognitionStore((s) => s.nodes);
  const states = useCognitionStore((s) => s.states);
  const lastVisited = useMemo(() => findLastLearningPoint(nodes, states), [nodes, states]);
  const lastNode = lastVisited === null ? undefined : nodes[lastVisited.nodeId];
  const lastState = lastVisited === null ? undefined : states[lastVisited.nodeId];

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
    navigate('/onboarding?direction=' + q + '&path=' + pathQ, { state: { rawText: report } });
  };
  const goDirectQuiz = () => { if (direction) navigate('/quiz?direction=' + q + '&entry=direct&path=' + pathQ); };

  return (
    <div>
      <PageHeader
        eyebrow="知识导航"
        title="入口"
        subtitle="先选一个方向（可逐级细分），由你决定何时进入下一步，再用自述或直接小测确认知识边界——小测以你所选方向为基准。"
      />

      {/* 核心循环示意（§9.1 空态说明） */}
      <Card flush className="mb-6 overflow-hidden">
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

      <WizardSteps step={step} onBack={() => setStep(1)} />

      {step === 1 ? (
        <Card className="peel-in">
          <div className="mb-1 flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold">第 1 步 · 选方向</h2>
            {direction ? <Badge tone="accent" icon={<Icon name="compass" size={12} />}>{direction}</Badge> : null}
          </div>

          {/* 方向面包屑：可回退到任意上层 */}
          <nav aria-label="方向路径" className="mb-4 flex flex-wrap items-center gap-1 text-sm">
            <button type="button" onClick={() => { setPath([]); setPending(null); }} className={['rounded px-1.5 py-0.5 hover:bg-sunken', path.length === 0 ? 'font-medium text-accent-hover' : 'text-muted'].join(' ')}>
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

          {path.length === 0 ? (
            <div className="kn-stagger flex flex-wrap gap-2">
              {PRESET_DIRECTIONS.map((d) => (
                <Chip key={d} icon={<Icon name={directionIcon(d)} size={14} />} onClick={() => pickTop(d)}>{d}</Chip>
              ))}
            </div>
          ) : (
            <SubDirections direction={direction} depth={path.length - 1} onPick={pickSub} />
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
            <Button variant="primary" icon={<Icon name="chevron-right" size={16} />} onClick={() => setStep(2)} disabled={!direction}>
              下一步 · 诊断知识边界
            </Button>
          </div>
        </Card>
      ) : (
        <Card className="flex flex-col">
          <div className="mb-1 flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold">第 2 步 · 诊断知识边界</h2>
            <Button size="sm" variant="ghost" icon={<Icon name="arrow-left" size={14} />} onClick={() => setStep(1)}>上一步</Button>
          </div>
          <p className="mb-3 text-sm text-muted">
            两种方式都会进入自适应小测量来确认边界（H1 双入口），小测以第 1 步所选方向为基准。
          </p>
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
              placeholder={'例如：我对「' + direction + '」看过一些科普视频，但数学基础比较模糊……'}
              value={report}
              onChange={(e) => setReport(e.target.value)}
              aria-label="自述印象"
            />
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
              直接开始小测
            </Button>
          </div>
        </Card>
      )}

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
          <Button size="sm" variant="ghost" icon={<Icon name="upload" size={15} />} onClick={() => navigate('/settings')} title="在设置页导入工作副本">
            导入文件
          </Button>
          <Button size="sm" variant="ghost" icon={<Icon name="settings" size={15} />} onClick={() => navigate('/settings')}>
            设置
          </Button>
        </Card>
      </div>
    </div>
  );
}
