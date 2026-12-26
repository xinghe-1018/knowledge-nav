import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { TextArea } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { MasteryDot, MASTERY_LABEL } from '@/components/ui/MasteryDot';
import { DifficultyPips, XpBar } from '@/components/ui/GameHud';
import { LoadingState, ErrorState, EmptyState } from '@/components/ui/StateViews';
import { useSettingsStore } from '@/stores/settingsStore';
import { useCognitionStore } from '@/stores/cognitionStore';
import { useViewStore } from '@/stores/viewStore';
import { openNodeContent } from '@/services/viewNavigator';
import { pickResumableSession, resumeMeasurement, syncMeasurementSession } from '@/services/measurement';
import { buildErrorAnalysis, buildKnowledgePortrait } from '@/services/quizPortrait';
import {
  ensureDirectionNode,
  finishMeasurement,
  startMeasurement,
} from '@/services/measurement';
import { QuizEngine, QuizEngineError, MIN_REPORT_QUESTIONS, type AnswerOutcome } from '@/services/quizEngine';
import type { BoundaryReport, EntryPath, ExtractedClaim, QuizItem, QuizSession } from '@/types';

interface QuizLocationState { claims?: ExtractedClaim[] }

function messageOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

/** 概念 canonicalKey → 节点 label（报告里只有 key，界面要给人看的名字）。 */
function labelOfKey(nodes: Record<string, { label: string; canonicalKey: string }>, canonicalKey: string): string {
  for (const node of Object.values(nodes)) {
    if (node.canonicalKey === canonicalKey) return node.label;
  }
  return canonicalKey;
}

/**
 * 自适应小测量（§6.1，M1 引擎接线）：
 * 入口页 / 自述确认 → 本页 startMeasurement → 逐题 next/answer（答题证据实时落库）
 * → finishMeasurement 产出 BoundaryReport → 建议入口可直接进入内容页。
 *
 * 刷新/回退不丢结果：结束时把 quizSessionId 记到栈顶，回退到 /quiz?session=… 时从工作副本恢复报告。
 */
export function QuizPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const direction = params.get('direction') ?? '';
  const entry: EntryPath = params.get('entry') === 'direct' ? 'direct' : 'self-report';
  const pathParam = params.get('path') ?? '';
  const sessionParam = params.get('session');

  const maxQuestions = useSettingsStore((s) => s.quizMaxQuestions);
  const nodes = useCognitionStore((s) => s.nodes);
  const quizSessions = useCognitionStore((s) => s.quizSessions);

  const engineRef = useRef<QuizEngine | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [item, setItem] = useState<QuizItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState<string | null>(null);
  const [shortText, setShortText] = useState('');
  const [outcome, setOutcome] = useState<AnswerOutcome | null>(null);
  const [finished, setFinished] = useState<{ session: QuizSession; report?: BoundaryReport } | null>(null);
  const [resumed, setResumed] = useState(false);

  const claims = (location.state as QuizLocationState | null)?.claims;

  const finishNow = (userEnded: boolean) => {
    const engine = engineRef.current;
    if (engine === null) return;
    try {
      const result = finishMeasurement(engine, { userEnded });
      setFinished({ session: result.session, ...(result.report === undefined ? {} : { report: result.report }) });
      setItem(null);
      setOutcome(null);
      // 栈顶补会话 id：回退/刷新后能恢复到报告，而不是从第一题重开
      useViewStore.getState().patchTop({ quizSessionId: result.session.id });
    } catch (caught) {
      setLoadError(messageOf(caught));
    }
  };

  const loadNext = async () => {
    const engine = engineRef.current;
    if (engine === null) return;
    setBusy(true);
    setLoadError(null);
    try {
      const nextItem = await engine.next();
      syncMeasurementSession(engine);
      setItem(nextItem);
      setChoice(null);
      setShortText('');
      setOutcome(null);
    } catch (caught) {
      if (caught instanceof QuizEngineError && (caught.code === 'stopped' || caught.code === 'no-target-concept' || caught.code === 'finished')) {
        finishNow(false);
      } else {
        setLoadError(messageOf(caught));
      }
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (sessionParam !== null) return undefined; // 报告恢复模式：不新建会话
    if (direction.length === 0) {
      setStartError('缺少方向参数：请从入口先选一个方向。');
      return undefined;
    }
    let cancelled = false;
    setStartError(null);
    setLoadError(null);
    setItem(null);
    setOutcome(null);
    setFinished(null);

    void (async () => {
      setBusy(true);
      try {
        const directionNodeId = ensureDirectionNode(direction);
        if (cancelled) return;
        useViewStore.getState().patchTop({ nodeId: directionNodeId });
        // 中途离开再回来：优先续测同方向同路径的活跃会话（m01751），不重开第一题；
        // 多个 active 会话时由 pickResumableSession 选进度最多的一个（2026-12-09 竞态修复）。
        const resumable = pickResumableSession(useCognitionStore.getState().quizSessions, directionNodeId, entry);
        let engine: QuizEngine;
        if (resumable !== undefined) {
          engine = resumeMeasurement(resumable);
          setResumed(true);
        } else {
          engine = startMeasurement({
            direction,
            directionNodeId,
            entryPath: entry,
            ...(claims === undefined ? {} : { claims }),
          });
          setResumed(false);
        }
        engineRef.current = engine;
        const first = engine.pendingItem ?? (await engine.next());
        syncMeasurementSession(engine);
        if (!cancelled) setItem(first);
      } catch (caught) {
        if (cancelled) return;
        if (caught instanceof QuizEngineError && caught.code === 'finished') finishNow(false);
        else setStartError(messageOf(caught));
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();

    return () => {
      cancelled = true;
      engineRef.current = null;
    };
    // claims 只在首次进入时使用（自述路径），后续重开测量不再复用旧 claims
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [direction, entry, sessionParam]);

  const submit = async (value: string) => {
    const engine = engineRef.current;
    if (engine === null || busy || item === null) return;
    if (value.trim().length === 0) return;
    setBusy(true);
    setLoadError(null);
    try {
      const result = await engine.answer(value);
      syncMeasurementSession(engine);
      setOutcome(result);
      setChoice(value);
    } catch (caught) {
      setLoadError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };

  const markDontKnow = async () => {
    const engine = engineRef.current;
    if (engine === null || busy || item === null) return;
    setBusy(true);
    setLoadError(null);
    try {
      const result = await engine.dontKnow();
      syncMeasurementSession(engine);
      setOutcome(result);
      setChoice(null);
    } catch (caught) {
      setLoadError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };

  const skipItem = () => {
    const engine = engineRef.current;
    if (engine === null || busy || item === null) return;
    try {
      engine.skip();
      syncMeasurementSession(engine);
    } catch (caught) {
      setLoadError(messageOf(caught));
      return;
    }
    void loadNext();
  };

  const answeredCount = engineRef.current?.answeredCount ?? 0;
  const difficulty = engineRef.current?.currentDifficulty ?? 2;
  const engineSession = engineRef.current?.quizSession;

  /* ------------------------------ 报告 ------------------------------ */
  const restored = sessionParam === null ? undefined : quizSessions[sessionParam];
  const activeSession = finished?.session ?? restored;
  const report = finished?.report ?? restored?.boundary;

  if (activeSession !== undefined && report !== undefined) {
    const perConcept = report.perConcept;
    const suggested = report.suggestedEntryNodeIds;
    const errors = buildErrorAnalysis(activeSession);
    const portrait = buildKnowledgePortrait(activeSession, report);
    return (
      <div>
        <PageHeader
          eyebrow="测量完成"
          title="认知边界报告"
          subtitle={'已答 ' + report.questionsAnswered + ' 题 · ' + report.overallLevel + (report.lowConfidence ? ' · 题量偏少，结论仅供参考' : '')}
          actions={<Button variant="ghost" icon={<Icon name="arrow-left" size={15} />} onClick={() => navigate('/entry')}>回入口</Button>}
        />
        <div className="grid gap-6 lg:grid-cols-[1fr_1fr]">
          <Card className="peel-in">
            <h2 className="mb-4 text-base font-semibold">各概念掌握度</h2>
            <p className="mb-4 text-xs leading-5 text-muted">
              状态来自本次作答；百分比是系统估计你「再遇同类题做对的把握」，不是考试分数。「未测」表示证据还不够，所以不显示把握估计；答得越多，估计越可靠。
            </p>
            <ul className="space-y-2.5">
              {perConcept.map((c) => (
                <li key={c.canonicalKey} className="flex items-center gap-3 text-sm">
                  <MasteryDot mastery={c.mastery} />
                  <span className="min-w-0 flex-1 truncate text-ink">{labelOfKey(nodes, c.canonicalKey)}</span>
                  {c.mastery === 'unknown' ? (
                    <span className="text-right text-xs text-muted">证据还不够，再答一题更能看清</span>
                  ) : (
                    <XpBar value={c.confidence} className="w-28 shrink-0" ariaLabel="系统估计：再遇同类题做对的把握" />
                  )}
                  <span className="w-12 text-right text-xs text-muted">{MASTERY_LABEL[c.mastery]}</span>
                </li>
              ))}
            </ul>
          </Card>
          <Card className="peel-in">
            <h2 className="mb-4 text-base font-semibold">建议从这里开始</h2>
            <p className="mb-4 text-xs leading-5 text-muted">先补最需要练的概念；第一个是现在最值得先看的。读完后回到文末，标记你是「理解」「模糊」还是「没懂」。</p>
            {suggested.length === 0 ? (
              <p className="text-sm text-muted">没有可推荐的概念节点。</p>
            ) : (
              <div className="space-y-3">
                {suggested.map((nodeId, index) => (
                  <Card key={nodeId} interactive flush className="flex items-center gap-3 p-3">
                    <MasteryDot mastery="unknown" />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{nodes[nodeId]?.label ?? nodeId}</span>
                    <Button
                      size="sm"
                      variant={index === 0 ? 'primary' : 'secondary'}
                      onClick={() => { openNodeContent(nodeId); navigate('/node/' + encodeURIComponent(nodeId)); }}
                    >
                      进入
                    </Button>
                  </Card>
                ))}
              </div>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="ghost" icon={<Icon name="network" size={15} />} onClick={() => navigate('/tree')}>看知识树</Button>
              <Button variant="ghost" icon={<Icon name="refresh" size={15} />} onClick={() => navigate('/quiz?direction=' + encodeURIComponent(direction) + '&entry=' + entry, { replace: true })}>
                重新测量
              </Button>
            </div>
          </Card>
        </div>
        <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_1fr]">
          <Card className="peel-in">
            <div className="mb-4 flex items-center gap-2">
              <h2 className="flex items-center gap-2 text-base font-semibold"><Icon name="alert" size={16} className="text-warning" />错点分析</h2>
              <Button size="sm" variant="ghost" className="ml-auto" icon={<Icon name="chest" size={14} />} onClick={() => navigate('/mistakes')}>去错题本</Button>
            </div>
            {errors.length === 0 ? (
              <p className="text-sm text-muted">没有错题</p>
            ) : (
              <ul className="space-y-3">
                {errors.map((e) => (
                  <li key={e.itemId} className="rounded-xl border-2 border-dashed border-warning bg-warning-soft/40 p-3">
                    <div className="mb-1 flex flex-wrap items-center gap-2">
                      <Badge tone="warning">{e.kind === 'dont-know' ? '标记不会' : e.verdict === 'partial' ? '半对' : '答错'}</Badge>
                      <Badge tone="neutral">d{e.difficulty}</Badge>
                      <span className="text-xs text-muted">{labelOfKey(nodes, e.conceptKey)}</span>
                    </div>
                    <p className="text-sm text-ink">{e.prompt}</p>
                    <p className="mt-1 text-xs text-muted">你的答案：{e.userAnswer} · 正确：{e.correctAnswer}</p>
                    <p className="mt-1 text-xs leading-5 text-ink-soft">{e.explanation}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card className="peel-in">
            <h2 className="mb-4 flex items-center gap-2 text-base font-semibold"><Icon name="map" size={16} className="text-accent" />知识画像</h2>
            <p className="mb-3 text-sm leading-6 text-ink-soft">{portrait.summary}</p>
            <p className="mb-3 text-xs leading-5 text-muted">「已经理解」表示这次答对了；「还要练」是这次答错或标记不会的概念；「判断不足」表示题目还没问到，先不下结论。</p>
            <div className="space-y-2 text-xs">
              <p className="flex flex-wrap items-center gap-1.5">
                <span className="font-bold text-success">已经理解</span>
                {portrait.strengths.length === 0 ? <span className="text-muted">暂无</span> : portrait.strengths.map((k) => <Badge key={k} tone="success">{labelOfKey(nodes, k)}</Badge>)}
              </p>
              <p className="flex flex-wrap items-center gap-1.5">
                <span className="font-bold text-warning">还要练</span>
                {portrait.gaps.length === 0 ? <span className="text-muted">暂无</span> : portrait.gaps.map((k) => <Badge key={k} tone="warning">{labelOfKey(nodes, k)}</Badge>)}
              </p>
              <p className="flex flex-wrap items-center gap-1.5">
                <span className="font-bold text-muted">判断不足</span>
                {portrait.untested.length === 0 ? <span className="text-muted">暂无</span> : portrait.untested.map((k) => <Badge key={k} tone="neutral">{labelOfKey(nodes, k)}</Badge>)}
              </p>
            </div>
          </Card>
        </div>
      </div>
    );
  }

  /* --------------------------- 题量不足 / 出错 --------------------------- */
  if (activeSession !== undefined && report === undefined) {
    return (
      <div>
        <PageHeader eyebrow="测量结束" title="不足以生成边界报告" subtitle={'本次只答了 ' + activeSession.items.filter((i) => i.result !== undefined).length + ' 题（至少 ' + MIN_REPORT_QUESTIONS + ' 题）。'} />
        <EmptyState
          icon="gauge"
          title="题量不足"
          action={
            <div className="flex gap-2">
              <Button variant="primary" icon={<Icon name="refresh" size={15} />} onClick={() => navigate('/quiz?direction=' + encodeURIComponent(direction) + '&entry=' + entry, { replace: true })}>重新测量</Button>
              <Button variant="secondary" icon={<Icon name="network" size={15} />} onClick={() => navigate('/tree')}>去知识树</Button>
            </div>
          }
        />
      </div>
    );
  }

  /* ------------------------------ 答题中 ------------------------------ */
  return (
    <div>
      <PageHeader
        eyebrow="第 2 步 · 测量"
        title="自适应小测量"
        subtitle={'方向「' + (pathParam ? pathParam.split('/').join(' / ') : direction) + '」· ' + (entry === 'direct' ? '直选路径' : '自述路径')}
        actions={<Button variant="ghost" icon={<Icon name="arrow-left" size={15} />} onClick={() => navigate(entry === 'direct' ? '/entry' : '/onboarding?direction=' + encodeURIComponent(direction) + '&path=' + encodeURIComponent(pathParam))}>返回</Button>}
      />

      <Card flush className="mb-5 flex flex-wrap items-center gap-4 p-4">
        <span className="text-sm tabular-nums text-ink-soft">已答 <strong className="text-ink">{answeredCount}</strong> 题 / 最多 {maxQuestions}</span>
        <DifficultyPips level={difficulty} />
        <Badge tone="accent">{entry === 'direct' ? '直选路径' : '自述路径'}</Badge>
        {resumed ? <Badge tone="success" icon={<Icon name="footprints" size={12} />}>继续上次测量</Badge> : null}
        {engineSession?.id ? <Badge tone="outline">会话 {engineSession.id.slice(-6)}</Badge> : null}
        <Button size="sm" variant="secondary" className="ml-auto" disabled={answeredCount < MIN_REPORT_QUESTIONS || busy} onClick={() => finishNow(true)}>
          提前结束
        </Button>
      </Card>

      {startError ? <ErrorState title="无法开始测量" description={startError} onRetry={() => navigate('/entry')} /> : null}
      {loadError ? <div className="mb-4"><ErrorState description={loadError} onRetry={() => void loadNext()} /></div> : null}
      {busy && item === null && startError === null ? <LoadingState label="正在出题（T3 自适应难度）…" /> : null}

      {item !== null ? (
        <Card className="mx-auto max-w-2xl">
          <div className="mb-4 flex items-center gap-2">
            <Badge tone="accent">{item.type === 'mcq' ? '单选' : item.type === 'true-false' ? '判断' : '简答'}</Badge>
            <Badge tone="neutral">难度 {item.difficulty}</Badge>
            <span className="ml-auto text-xs text-muted">考察：{labelOfKey(nodes, item.targetCanonicalKey)}</span>
          </div>
          <p className="mb-5 text-[17px] font-medium leading-7 text-ink">{item.prompt}</p>

          {item.type === 'short' ? (
            <div className="space-y-3">
              <TextArea
                placeholder="用自己的话作答…"
                value={shortText}
                onChange={(e) => setShortText(e.target.value)}
                disabled={outcome !== null}
                aria-label="简答作答"
              />
              {outcome === null ? (
                <Button variant="primary" loading={busy} disabled={shortText.trim().length < 2} onClick={() => void submit(shortText)}>提交</Button>
              ) : null}
            </div>
          ) : (
            <div key={item.prompt} className="kn-crossfade grid gap-3">
              {(item.options ?? []).map((opt, i) => {
                const isChoice = choice === opt;
                const isAnswer = outcome !== null && opt === item.answer;
                const isWrong = outcome !== null && isChoice && opt !== item.answer;
                return (
                  <button
                    key={opt}
                    type="button"
                    disabled={outcome !== null || busy}
                    onClick={() => void submit(opt)}
                    className={[
                      'flex items-center gap-3 rounded-xl border px-5 py-3.5 text-left text-sm pressable',
                      isAnswer ? 'border-success bg-success-soft text-ink'
                        : isWrong ? 'border-danger bg-danger-soft text-ink'
                        : isChoice ? 'border-accent-line bg-accent-soft'
                        : 'border-line bg-surface hover:border-line-strong hover:bg-sunken',
                    ].join(' ')}
                  >
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-line-strong text-xs text-muted">
                      {item.type === 'true-false' ? (i === 0 ? '✓' : '✗') : String.fromCharCode(65 + i)}
                    </span>
                    <span className="flex-1">{opt}</span>
                    {isAnswer ? <Icon name="check" size={16} className="text-success" /> : null}
                    {isWrong ? <Icon name="x" size={16} className="text-danger" /> : null}
                  </button>
                );
              })}
            </div>
          )}

          {item !== null && outcome === null ? (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Button size="sm" variant="ghost" icon={<Icon name="alert" size={14} />} disabled={busy} onClick={() => void markDontKnow()}>不会</Button>
              <Button size="sm" variant="ghost" icon={<Icon name="footprints" size={14} />} disabled={busy} onClick={skipItem}>跳过</Button>
            </div>
          ) : null}

          {outcome !== null ? (
            <div className="mt-5 rounded-md bg-sunken p-4">
              <div className="mb-1.5 flex flex-wrap items-center gap-2">
                {outcome.verdict === 'correct' ? (
                  <Badge tone="success" icon={<Icon name="check" size={12} />}>回答正确</Badge>
                ) : outcome.verdict === 'partial' ? (
                  <Badge tone="warning" icon={<Icon name="info" size={12} />}>部分正确</Badge>
                ) : outcome.item.result?.kind === 'dont-know' ? (
                  <Badge tone="warning" icon={<Icon name="alert" size={12} />}>标记不会</Badge>
                ) : (
                  <Badge tone="danger" icon={<Icon name="x" size={12} />}>回答错误</Badge>
                )}
                <span className="text-xs text-muted">判分置信 {Math.round(outcome.confidence * 100)}%</span>
                {outcome.stop.stop ? <Badge tone="accent">已达停止条件：{outcome.stop.reason ?? '边界稳定'}</Badge> : null}
              </div>
              <p className="text-sm leading-6 text-ink-soft">{outcome.feedback}</p>
              <div className="mt-4 flex flex-wrap gap-2">
                {outcome.stop.stop ? (
                  <Button variant="primary" icon={<Icon name="check" size={15} />} onClick={() => finishNow(false)}>查看边界报告</Button>
                ) : (
                  <Button variant="primary" loading={busy} icon={<Icon name="chevron-right" size={15} />} onClick={() => void loadNext()}>下一题</Button>
                )}
                {answeredCount >= MIN_REPORT_QUESTIONS && !outcome.stop.stop ? (
                  <Button variant="secondary" onClick={() => finishNow(true)}>结束并看报告</Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </Card>
      ) : null}

      {item === null && busy === false && startError === null && activeSession === undefined ? (
        <EmptyState
          icon="gauge"
          title="暂无题目"
          action={<Button variant="primary" icon={<Icon name="refresh" size={15} />} onClick={() => void loadNext()}>重试</Button>}
        />
      ) : null}
    </div>
  );
}
