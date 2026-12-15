/**
 * 定向直达·确认门（OUTLINE-M13 §M13.2 / D4 / D6 / D7）：
 * 输入或选中联想后，先让用户确认「学什么、按方向还是知识点、挂在哪」——
 * 只读 cognitionStore 判断是否学过（不落库、不压栈）；确认与落库在 EntryPage / openTarget。
 */
import { useEffect, useId, useMemo, useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Select, TextInput } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { MasteryDot, MASTERY_LABEL } from '@/components/ui/MasteryDot';
import { ErrorState } from '@/components/ui/StateViews';
import { normalizeLabel } from '@/lib/canonicalKey';
import { DIRECTION_POOL } from '@/lib/demo';
import { buildSubjectIndex } from '@/services/subjects';
import {
  findExistingTarget,
  TARGET_PARENT_POOL_PREFIX,
  type TargetKind,
} from '@/services/targetEntry';
import { useCognitionStore } from '@/stores/cognitionStore';

export interface TargetConfirmProps {
  label: string;
  kind: TargetKind;
  /** '' = 不指定；节点 id = 已有方向；'pool:<label>' = 方向池里还没建节点的方向（确认时自动建）。 */
  parentNodeId: string;
  onKindChange: (kind: TargetKind) => void;
  onParentChange: (parent: string) => void;
  onConfirm: () => void;
  onDiagnose: () => void;
  onCancel: () => void;
  busy: boolean;
  error: string | null;
}

interface ParentOption {
  value: string;
  label: string;
}

export function TargetConfirm({
  label, kind, parentNodeId, onKindChange, onParentChange, onConfirm, onDiagnose, onCancel, busy, error,
}: TargetConfirmProps) {
  const nodes = useCognitionStore((s) => s.nodes);
  const edges = useCognitionStore((s) => s.edges);
  const states = useCognitionStore((s) => s.states);
  const radioName = useId();

  const existing = useMemo(() => findExistingTarget(label, nodes), [label, nodes]);
  const existingState = existing === undefined ? undefined : states[existing.id];
  /** 已存在的节点不改层级（D6）：粒度单选锁定，沿用它在谱系里的位置。 */
  const kindLocked = existing !== undefined;

  const subjectIndex = useMemo(() => buildSubjectIndex(nodes, edges), [nodes, edges]);

  const { roots, pools } = useMemo(() => {
    const rootOptions: ParentOption[] = subjectIndex.subjects.map((subject) => ({ value: subject.id, label: subject.label }));
    const takenLabels = new Set(rootOptions.map((option) => normalizeLabel(option.label)));
    const poolOptions: ParentOption[] = DIRECTION_POOL
      .filter((item) => !takenLabels.has(normalizeLabel(item)))
      .map((item) => ({ value: TARGET_PARENT_POOL_PREFIX + item, label: item }));
    if (parentNodeId !== '') {
      if (parentNodeId.startsWith(TARGET_PARENT_POOL_PREFIX)) {
        const poolLabel = parentNodeId.slice(TARGET_PARENT_POOL_PREFIX.length);
        const already = poolOptions.some((option) => option.value === parentNodeId)
          || rootOptions.some((option) => normalizeLabel(option.label) === normalizeLabel(poolLabel));
        if (!already) poolOptions.unshift({ value: parentNodeId, label: poolLabel });
      } else if (!rootOptions.some((option) => option.value === parentNodeId)) {
        const node = nodes[parentNodeId];
        rootOptions.unshift({ value: parentNodeId, label: node?.label ?? '当前选中的方向' });
      }
    }
    return { roots: rootOptions, pools: poolOptions };
  }, [subjectIndex, parentNodeId, nodes]);

  const [parentFilter, setParentFilter] = useState('');
  useEffect(() => { setParentFilter(''); }, [label]);

  const filterNorm = normalizeLabel(parentFilter);
  const matchesFilter = (option: ParentOption) => option.value === parentNodeId
    || filterNorm.length === 0
    || normalizeLabel(option.label).includes(filterNorm);
  const visibleRoots = roots.filter(matchesFilter);
  const visiblePools = pools.filter(matchesFilter);
  const hasParentChoice = parentNodeId !== '';

  return (
    <Card className="peel-in mb-5 border-2 border-accent-line" role="region" aria-label={'确认直接学：' + label} data-target-confirm>
      <div className="flex flex-wrap items-center gap-2">
        <Icon name="compass" size={16} className="text-accent" />
        <h3 className="text-base font-bold text-ink">直接学「{label}」</h3>
        <Badge tone={kind === 'direction' ? 'accent' : 'neutral'} icon={<Icon name={kind === 'direction' ? 'signpost' : 'book'} size={12} />}>
          {kind === 'direction' ? '方向' : '知识点'}
        </Badge>
      </div>

      {existing !== undefined ? (
        <p className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-line bg-sunken px-3 py-2 text-sm text-ink-soft">
          <Icon name="check" size={14} className="shrink-0 text-success" />
          <span className="font-medium text-ink">已经学过这个{kind === 'direction' ? '方向' : '知识点'}</span>
          <span className="text-muted">·</span>
          <span>访问 {existingState?.visitCount ?? 0} 次</span>
          <span className="text-muted">·</span>
          <span className="inline-flex items-center gap-1.5">
            <MasteryDot mastery={existingState?.mastery ?? 'unknown'} size={8} />
            掌握度 {MASTERY_LABEL[existingState?.mastery ?? 'unknown']}
          </span>
        </p>
      ) : (
        <p className="mt-3 flex items-center gap-2 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-sm text-warning">
          <Icon name="sparkles" size={14} className="shrink-0" />
          <span>将新建{kind === 'direction' ? '方向' : '知识点'}「{label}」</span>
        </p>
      )}

      <fieldset className="mt-4 border-0 p-0">
        <legend className="mb-1.5 text-xs font-bold text-muted">按什么粒度学</legend>
        <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="学它的粒度">
          <label
            className={[
              'inline-flex items-center gap-2 rounded-full border-2 px-3 py-1.5 text-sm',
              kind === 'direction'
                ? 'border-accent-line bg-accent-soft font-medium text-accent-hover'
                : 'border-line bg-surface text-ink-soft',
              kindLocked ? 'cursor-not-allowed opacity-70' : 'cursor-pointer hover:border-line-strong',
            ].join(' ')}
          >
            <input
              type="radio"
              name={radioName}
              checked={kind === 'direction'}
              disabled={kindLocked || busy}
              onChange={() => { if (!kindLocked) onKindChange('direction'); }}
              className="h-3.5 w-3.5 accent-[var(--color-accent)]"
            />
            <span>方向（学科级）</span>
          </label>
          <label
            className={[
              'inline-flex items-center gap-2 rounded-full border-2 px-3 py-1.5 text-sm',
              kind === 'concept'
                ? 'border-accent-line bg-accent-soft font-medium text-accent-hover'
                : 'border-line bg-surface text-ink-soft',
              kindLocked ? 'cursor-not-allowed opacity-70' : 'cursor-pointer hover:border-line-strong',
            ].join(' ')}
          >
            <input
              type="radio"
              name={radioName}
              checked={kind === 'concept'}
              disabled={kindLocked || busy}
              onChange={() => { if (!kindLocked) onKindChange('concept'); }}
              className="h-3.5 w-3.5 accent-[var(--color-accent)]"
            />
            <span>知识点</span>
          </label>
        </div>
        {kindLocked ? (
          <p className="mt-2 text-xs text-muted">它已经存在于你的谱系里，沿用原来的层级（这里不改类型）。</p>
        ) : (
          <p className="mt-2 text-xs text-muted">
            {kind === 'direction'
              ? '方向是学科级的一整块（会进知识树的「学科」根）。'
              : '知识点是更细的一站，通常挂在某个方向下面。'}
          </p>
        )}
      </fieldset>

      <div className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <div>
          <p className="mb-1.5 text-xs font-bold text-muted">筛选归属方向（可留空）</p>
          <TextInput
            aria-label="筛选归属方向"
            placeholder="比如：计算机"
            value={parentFilter}
            onChange={(event) => setParentFilter(event.target.value)}
            disabled={busy}
          />
        </div>
        <div>
          <label htmlFor="target-parent-select" className="mb-1.5 block text-xs font-bold text-muted">它归属在哪个方向下</label>
          <Select
            id="target-parent-select"
            aria-label="归属方向"
            value={parentNodeId}
            onChange={(event) => onParentChange(event.target.value)}
            disabled={busy}
          >
            <option value="">不指定（先独立学）</option>
            {visibleRoots.length > 0 ? (
              <optgroup label="已有方向">
                {visibleRoots.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </optgroup>
            ) : null}
            {visiblePools.length > 0 ? (
              <optgroup label="方向池（确认时自动建成方向）">
                {visiblePools.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </optgroup>
            ) : null}
          </Select>
          <p className="mt-1.5 text-xs text-muted">
            {hasParentChoice
              ? '确认后它会挂在所选方向下面；知识树里能顺着走回来，补测也以这个方向为基准。'
              : '不选的话，它在知识树里是一个独立的根；补测以它自己为基准方向。'}
          </p>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <Button variant="primary" icon={<Icon name="compass" size={15} />} onClick={onConfirm} loading={busy} disabled={busy}>
          直接开始学
        </Button>
        <Button variant="secondary" icon={<Icon name="gauge" size={15} />} onClick={onDiagnose} disabled={busy}>
          先诊断边界
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          取消
        </Button>
        {busy ? <span className="text-xs text-muted" role="status">正在确认是不是同一个知识点…</span> : null}
      </div>
      {error !== null ? (
        <div className="mt-3">
          <ErrorState
            title="没打开成功"
            description={error}
            onRetry={onConfirm}
            hint="可以重试；也可以先取消，换个写法再试。"
          />
        </div>
      ) : null}
    </Card>
  );
}
