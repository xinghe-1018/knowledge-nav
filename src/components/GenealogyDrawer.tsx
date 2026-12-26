import { useMemo } from 'react';
import { Icon } from './ui/Icon';
import { Button } from './ui/Button';
import { MasteryDot, MASTERY_LABEL } from './ui/MasteryDot';
import { XpBar } from './ui/GameHud';
import { useCognitionStore } from '@/stores/cognitionStore';
import { buildKnowledgeTree } from '@/services/knowledgeTree';
import { formatEvidenceTime, summarizeEvidence } from '@/services/genealogy';
import type { EvidenceSource, Mastery, UserNodeState } from '@/types';

const ORDER: Mastery[] = ['understood', 'applied', 'blurry', 'confused', 'unknown'];

const SOURCE_TONE: Record<EvidenceSource, string> = {
  'self-report': 'bg-line-strong',
  quiz: 'bg-success',
  behavior: 'bg-accent',
  'user-mark': 'bg-warning',
  correction: 'bg-danger',
};

const EXPOSURE_LABEL: Record<UserNodeState['exposure'], string> = {
  none: '没打开过',
  seen: '看过',
  studied: '读过',
};

/**
 * 谱系侧栏（§9.8）：当前知识点状态 + 学习记录 + 掌握度分布。
 * 数据全部取自 cognitionStore 与 knowledgeTree（不再使用演示图）。
 * 面向用户统一叫「谱系」，不混用「抽屉 / 证据时间线 / θ / d3」这类内部说法（m08500）。
 */
export function GenealogyDrawer({ open, onClose, nodeId }: { open: boolean; onClose: () => void; nodeId?: string }) {
  const nodes = useCognitionStore((s) => s.nodes);
  const edges = useCognitionStore((s) => s.edges);
  const states = useCognitionStore((s) => s.states);
  const batches = useCognitionStore((s) => s.batches);

  // M11.2 起 buildKnowledgeTree 不再自己读 store（要能进 Worker），候选批显式传进来，
  // 这样「未看的延伸」统计口径与知识树页完全一致。
  const stats = useMemo(() => buildKnowledgeTree({ nodes, edges, states, batches }).stats, [nodes, edges, states, batches]);
  const node = nodeId === undefined ? undefined : nodes[nodeId];
  const state = nodeId === undefined ? undefined : states[nodeId];
  const counts = ORDER.map((m) => ({ m, n: Object.values(states).filter((s) => s.mastery === m).length }));
  const record = useMemo(
    () => summarizeEvidence(state?.evidence ?? [], state?.mastery ?? 'unknown'),
    [state?.evidence, state?.mastery],
  );
  const evidence = [...(state?.evidence ?? [])].sort((a, b) => b.at - a.at);

  return (
    <>
      <div
        aria-hidden="true"
        className={[
          'fixed inset-0 z-40 bg-ink/20 transition-opacity duration-[var(--motion-slow)] ease-out',
          open ? 'opacity-100' : 'pointer-events-none opacity-0',
        ].join(' ')}
        onClick={open ? onClose : undefined}
      />
      <aside
        className={['fixed right-0 top-0 z-50 flex h-full w-80 max-w-[85vw] flex-col border-l border-line bg-surface shadow-pop transition-transform duration-[var(--motion-slow)] [transition-timing-function:var(--ease-drawer)]', open ? 'translate-x-0' : 'pointer-events-none translate-x-full'].join(' ')}
        aria-label="我的谱系"
        aria-hidden={!open}
      >
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold"><Icon name="map" size={16} className="text-accent" />我的谱系</h2>
          <button type="button" onClick={onClose} aria-label="关闭谱系" className="rounded p-1 text-muted hover:bg-sunken hover:text-ink"><Icon name="x" size={16} /></button>
        </div>
        {node !== undefined ? (
          <div className="border-b border-line px-4 py-3">
            <XpBar value={state?.confidence ?? 0} label={'掌握程度 · ' + MASTERY_LABEL[state?.mastery ?? 'unknown']} />
          </div>
        ) : null}
        <div className="flex-1 space-y-5 overflow-auto p-4">
          <section>
            <p className="mb-2 text-xs font-medium uppercase tracking-wider text-muted">当前知识点</p>
            {node === undefined ? (
              <p className="text-sm text-muted">还没有打开任何知识点。</p>
            ) : (
              <div className="rounded-md bg-sunken px-3 py-2.5">
                <div className="flex items-center gap-2.5">
                  <MasteryDot mastery={state?.mastery ?? 'unknown'} />
                  <span className="flex-1 truncate text-sm font-medium text-ink">{node.label}</span>
                  <span className="text-xs text-muted">{MASTERY_LABEL[state?.mastery ?? 'unknown']}</span>
                </div>
                <p className="mt-1.5 pl-5 text-xs text-muted">
                  {EXPOSURE_LABEL[state?.exposure ?? 'none']} · 打开 {state?.visitCount ?? 0} 次
                  {state !== undefined ? ' · 把握 ' + Math.round(state.confidence * 100) + '%' : ''}
                </p>
              </div>
            )}
          </section>

          <section>
            <p className="mb-2 text-xs font-medium uppercase tracking-wider text-muted">学习记录</p>
            {record.total === 0 ? (
              <p className="text-sm text-muted">还没有学习记录</p>
            ) : (
              <>
                <div className="flex flex-wrap gap-1.5">
                  {record.bySource.quiz > 0 ? (
                    <span className="rounded-full border border-line bg-sunken/60 px-2 py-0.5 text-[11px] text-ink-soft">
                      小测 {record.bySource.quiz} 次{record.quizTotal > 0 ? ' · 答对 ' + record.quizCorrect : ''}
                    </span>
                  ) : null}
                  {record.bySource.behavior > 0 ? (
                    <span className="rounded-full border border-line bg-sunken/60 px-2 py-0.5 text-[11px] text-ink-soft">打开 {record.bySource.behavior} 次</span>
                  ) : null}
                  {record.bySource['user-mark'] > 0 ? (
                    <span className="rounded-full border border-line bg-sunken/60 px-2 py-0.5 text-[11px] text-ink-soft">标记 {record.bySource['user-mark']} 次</span>
                  ) : null}
                  {record.bySource['self-report'] > 0 ? (
                    <span className="rounded-full border border-line bg-sunken/60 px-2 py-0.5 text-[11px] text-ink-soft">自述 {record.bySource['self-report']} 次</span>
                  ) : null}
                  {record.bySource.correction > 0 ? (
                    <span className="rounded-full border border-line bg-sunken/60 px-2 py-0.5 text-[11px] text-ink-soft">纠错 {record.bySource.correction} 次</span>
                  ) : null}
                </div>
                {record.trajectory.length > 1 ? (
                  <p className="mt-2 text-xs leading-5 text-ink-soft">
                    掌握度：{record.trajectory.map((m) => MASTERY_LABEL[m]).join(' → ')}
                  </p>
                ) : null}
                <p className="mt-1 text-xs text-muted">
                  {record.lastAt === undefined ? '' : '最近 ' + formatEvidenceTime(record.lastAt)}
                  {record.studiedDays > 1 ? ' · 共学了 ' + record.studiedDays + ' 天' : ''}
                </p>
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-muted">全部记录（{record.total}）</summary>
                  <ul className="mt-2 space-y-3">
                    {evidence.map((e, i) => (
                      <li key={String(e.at) + '-' + i} className="flex gap-2.5 text-sm">
                        <span className={['mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full', SOURCE_TONE[e.source]].join(' ')} />
                        <span className="min-w-0 flex-1 text-ink-soft">{e.detail}</span>
                        <span className="shrink-0 text-xs text-muted">{formatEvidenceTime(e.at)}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              </>
            )}
          </section>


          <section>
            <p className="mb-2 text-xs font-medium uppercase tracking-wider text-muted">掌握度分布（共 {stats.total} 个 · 打开过 {stats.learned} 个）</p>
            <ul className="space-y-2">
              {counts.map(({ m, n }) => (
                <li key={m} className="flex items-center gap-2.5 text-sm">
                  <MasteryDot mastery={m} size={9} />
                  <span className="w-12 text-ink-soft">{MASTERY_LABEL[m]}</span>
                  <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-sunken">
                    <span
                      className="block h-full w-full origin-left rounded-full bg-accent/70 transition-transform duration-[var(--motion-slow)] ease-out"
                      style={{ transform: 'scaleX(' + (stats.total === 0 ? 0 : n / stats.total) + ')' }}
                    />
                  </span>
                  <span className="w-10 text-right text-xs tabular-nums text-muted">{n} 个</span>
                </li>
              ))}
            </ul>
          </section>
        </div>
        <div className="border-t border-line p-3">
          <Button size="sm" variant="ghost" className="w-full" icon={<Icon name="network" size={15} />} onClick={onClose}>收起谱系</Button>
        </div>
      </aside>
    </>
  );
}
