import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import type { Claim } from '@/types';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Field, TextArea, TextInput, Select } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { LoadingState, ErrorState, EmptyState } from '@/components/ui/StateViews';
import { confirmAndRecordSelfReport, runSelfReportExtraction } from '@/services/measurement';
import {
  addManualClaim,
  canConfirmSelfReport,
  removeClaim,
  setClaimValue,
  type SelfReportDraft,
} from '@/services/selfReport';
import { useAppBack } from '@/lib/appNav';

const CLAIM_LABEL: Record<Claim, string> = { knows: '已会', fuzzy: '模糊', confused: '混淆', missing: '没学过' };
const CLAIM_TONE: Record<Claim, 'success' | 'warning' | 'danger' | 'neutral'> = {
  knows: 'success', fuzzy: 'warning', confused: 'danger', missing: 'neutral',
};

/** 从入口页带过来的路由 state（自述原文）。deep-link 直接进本页时为空，降级为手输。 */
interface OnboardingLocationState { rawText?: string }

export function OnboardingPage() {
  const navigate = useNavigate();
  const back = useAppBack();
  const location = useLocation();
  const [params] = useSearchParams();
  const direction = params.get('direction') || '';
  const path = params.get('path') || '';
  const routeState = (location.state ?? {}) as OnboardingLocationState;

  const [rawText, setRawText] = useState(routeState.rawText ?? '');
  const [draft, setDraft] = useState<SelfReportDraft | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newLabel, setNewLabel] = useState('');
  const [confirming, setConfirming] = useState(false);

  const extract = async () => {
    const text = rawText.trim();
    if (text.length === 0) { setError('请先写几句你对这个方向的了解（或直接去小测）。'); return; }
    setLoading(true);
    setError(null);
    try {
      const result = await runSelfReportExtraction({ direction: direction || '未指定方向', rawText: text });
      setDraft(result);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setLoading(false);
    }
  };

  // 入口页已带原文：进页即抽取一次（StrictMode 下用 cancelled 防重复 setState）
  useEffect(() => {
    if (draft !== null || routeState.rawText === undefined) return;
    let cancelled = false;
    void (async () => {
      setLoading(true);
      try {
        const result = await runSelfReportExtraction({ direction: direction || '未指定方向', rawText: routeState.rawText ?? '' });
        if (!cancelled) setDraft(result);
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // 仅在首次挂载时自动抽取
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const addConcept = () => {
    const label = newLabel.trim();
    if (!label) return;
    setDraft((prev) => (prev === null ? prev : addManualClaim(prev, { label, claim: 'missing' })));
    setNewLabel('');
  };

  const confirm = () => {
    if (draft === null || !canConfirmSelfReport(draft)) return;
    setConfirming(true);
    try {
      const report = confirmAndRecordSelfReport(draft);
      navigate(
        '/quiz?direction=' + encodeURIComponent(direction || draft.direction) + '&entry=self-report&path=' + encodeURIComponent(path),
        { state: { claims: report.extracted } },
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      setConfirming(false);
    }
  };

  const claims = draft?.claims ?? [];

  return (
    <div>
      <PageHeader
        eyebrow="第 1 步 · 诊断"
        title="自述确认"
        subtitle={'核对模型从「' + (direction || '所选方向') + '」自述里抽出的概念：可改判级、删除或手动补充。确认后进入自适应小测量。'}
        actions={<Button variant="ghost" icon={<Icon name="arrow-left" size={15} />} onClick={back}>返回</Button>}
      />

      {draft === null ? (
        <Card className="mb-5">
          <Field label="你的自述" hint="随便写几句：学过什么、哪里模糊、哪里混淆。模型只抽取你原话里出现过的概念（quote 必须是原文子串）。" required>
            <TextArea
              className="min-h-32"
              placeholder={'例如：我对「' + (direction || '这个方向') + '」看过一些科普视频，数学基础比较模糊……'}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              aria-label="自述原文"
            />
          </Field>
          <div className="mt-3 flex items-center justify-between gap-3">
            <span className="text-xs tabular-nums text-muted">{rawText.length} 字</span>
            <Button variant="primary" loading={loading} icon={<Icon name="search" size={16} />} onClick={() => void extract()} disabled={rawText.trim().length < 4}>
              抽取概念
            </Button>
          </div>
          {error ? <div className="mt-4"><ErrorState description={error} onRetry={() => void extract()} /></div> : null}
        </Card>
      ) : (
        <>
          <Card className="mb-5 border-l-2 border-l-accent-line">
            <p className="mb-1.5 text-xs font-medium uppercase tracking-wider text-muted">你的原文（只读）</p>
            <p className="whitespace-pre-wrap text-[15px] leading-7 text-ink-soft">{draft.rawText}</p>
          </Card>

          {draft.warnings.length > 0 ? (
            <div className="mb-4 rounded-md border border-warning/30 bg-warning-soft px-4 py-2.5 text-sm text-warning" role="status">
              {draft.warnings.map((w) => <p key={w}>{w}</p>)}
            </div>
          ) : null}
          {draft.dropped.length > 0 ? (
            <p className="mb-4 text-xs text-muted">
              模型有 {draft.dropped.length} 条断言对不上原文，已丢弃：{draft.dropped.map((d) => d.reason).join('；')}
            </p>
          ) : null}

          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-base font-semibold">抽取到的概念 <span className="text-muted">({claims.length})</span></h2>
            <Badge tone="accent" icon={<Icon name="check" size={12} />}>quote 均为原文子串</Badge>
          </div>

          {claims.length === 0 ? (
            <EmptyState
              icon="search"
              title="没能从自述里识别出概念"
              description="可以手动补充你会的/没学过的概念，或直接去小测（自述不是必经步骤）。"
            />
          ) : (
            <div className="space-y-3">
              {claims.map((row) => (
                <Card key={row.canonicalKey} flush className="p-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-sm font-semibold text-ink">{row.label}</span>
                    <Badge tone={CLAIM_TONE[row.claim]}>{CLAIM_LABEL[row.claim]}</Badge>
                    <div className="ml-auto flex items-center gap-2">
                      <Select
                        className="h-8 w-28 text-[13px]"
                        value={row.claim}
                        aria-label={'判级：' + row.label}
                        onChange={(e) => setDraft((prev) => (prev === null ? prev : setClaimValue(prev, row.canonicalKey, e.target.value as Claim)))}
                      >
                        {(Object.keys(CLAIM_LABEL) as Claim[]).map((c) => <option key={c} value={c}>{CLAIM_LABEL[c]}</option>)}
                      </Select>
                      <Button size="sm" variant="ghost" aria-label={'删除 ' + row.label} onClick={() => setDraft((prev) => (prev === null ? prev : removeClaim(prev, row.canonicalKey)))}>
                        <Icon name="trash" size={15} />
                      </Button>
                    </div>
                  </div>
                  {row.quote ? (
                    <p className="mt-2 border-l-2 border-line pl-3 text-xs leading-5 text-muted">原文对照：「{row.quote}」</p>
                  ) : (
                    <p className="mt-2 text-xs text-muted">手动补充的概念（无原文对照）</p>
                  )}
                </Card>
              ))}
            </div>
          )}

          <Card flush className="mt-4 flex flex-wrap items-center gap-2 p-3">
            <Icon name="plus" size={16} className="ml-1 text-muted" />
            <TextInput
              className="h-9 max-w-xs flex-1"
              placeholder="手动补一个概念，如「贝叶斯定理」"
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') addConcept(); }}
              aria-label="手动补充概念"
            />
            <Button size="sm" variant="secondary" onClick={addConcept} disabled={!newLabel.trim()}>添加</Button>
          </Card>

          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5">
            <Button variant="ghost" icon={<Icon name="refresh" size={15} />} onClick={() => setDraft(null)}>重新写自述</Button>
            <Button
              variant="primary"
              size="lg"
              loading={confirming}
              icon={<Icon name="gauge" size={17} />}
              onClick={confirm}
              disabled={!canConfirmSelfReport(draft)}
            >
              确认，开始小测量
            </Button>
          </div>
        </>
      )}

      {loading ? <LoadingState label="正在从自述里抽取概念（T2）…" /> : null}
    </div>
  );
}
