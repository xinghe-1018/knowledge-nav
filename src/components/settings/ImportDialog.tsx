import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Modal, useModalDismiss } from '@/components/ui/Modal';
import type { MergeConflict } from '@/services/persistence/mergeEngine';
import type { ExportBundle } from '@/types';
import { countOf } from './shared';

export interface MergeReviewState {
  conflicts: MergeConflict[];
  resolutions: Record<string, 'local' | 'incoming'>;
}

export interface ImportDialogProps {
  bundle: ExportBundle;
  fileName: string | null;
  busy: boolean;
  mergeReview: MergeReviewState | null;
  /** 冲突项显示节点名用（缺了就退回 nodeId）。 */
  nodes: Record<string, { label: string }>;
  /** 文件选择器关闭后 activeElement 可能是隐藏 input；由数据卡显式传「导入」按钮。 */
  returnFocusTo?: HTMLElement | null;
  onCancel: () => void;
  onBackToConfirm: () => void;
  onStartMerge: () => void;
  onConfirmMerge: () => void;
  onOverwrite: () => void;
  onPickResolution: (key: string, value: 'local' | 'incoming') => void;
}

/**
 * 导入确认（M8.2 原样搬出）+ 合并冲突逐项裁决（H13：先预览，冲突由用户裁决再落库）。
 */
export function ImportDialog({
  bundle, fileName, busy, mergeReview, nodes, returnFocusTo = null, onCancel, onBackToConfirm, onStartMerge, onConfirmMerge, onOverwrite, onPickResolution,
}: ImportDialogProps) {
  return (
    <Modal labelledBy="import-dialog-title" onClose={onCancel} returnFocusTo={returnFocusTo}>
      <ImportDialogBody
        bundle={bundle} fileName={fileName} busy={busy} mergeReview={mergeReview} nodes={nodes}
        onBackToConfirm={onBackToConfirm} onStartMerge={onStartMerge} onConfirmMerge={onConfirmMerge}
        onOverwrite={onOverwrite} onPickResolution={onPickResolution}
      />
    </Modal>
  );
}

function ImportDialogBody({
  bundle, fileName, busy, mergeReview, nodes, onBackToConfirm, onStartMerge, onConfirmMerge, onOverwrite, onPickResolution,
}: Omit<ImportDialogProps, 'onCancel' | 'returnFocusTo'>) {
  const dismiss = useModalDismiss();
  return (
      <Card className="anim-pop relative z-10 w-full max-w-md shadow-pop">
        {mergeReview !== null ? (
          <>
            <h3 id="import-dialog-title" className="mb-2 flex items-center gap-2 text-base font-semibold"><Icon name="alert" size={17} />合并冲突确认</h3>
            <p className="mb-3 text-sm text-ink-soft">以下 {mergeReview.conflicts.length} 项冲突，逐项选择保留哪边（默认导入值）：</p>
            <div className="max-h-64 space-y-2 overflow-auto pr-1">
              {mergeReview.conflicts.map((conflict) => {
                const key = conflict.nodeId + '|' + conflict.field;
                const choice = mergeReview.resolutions[key] ?? 'incoming';
                const label = nodes[conflict.nodeId]?.label ?? conflict.nodeId;
                return (
                  <div key={key} className="rounded-md border border-line p-2">
                    <div className="mb-1.5 text-sm font-medium">{label} · {conflict.field === 'mastery' ? '掌握度' : '置信度'}</div>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => onPickResolution(key, 'local')} aria-pressed={choice === 'local'} className={'flex-1 rounded border px-2 py-1 text-xs transition-colors duration-[var(--motion-fast)] ' + (choice === 'local' ? 'border-accent bg-accent/10 text-accent' : 'border-line text-ink-soft')}>本地：{String(conflict.local)}</button>
                      <button type="button" onClick={() => onPickResolution(key, 'incoming')} aria-pressed={choice === 'incoming'} className={'flex-1 rounded border px-2 py-1 text-xs transition-colors duration-[var(--motion-fast)] ' + (choice === 'incoming' ? 'border-accent bg-accent/10 text-accent' : 'border-line text-ink-soft')}>导入：{String(conflict.incoming)}</button>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={onBackToConfirm}>返回</Button>
              <Button variant="primary" size="sm" loading={busy} onClick={onConfirmMerge}>确认合并</Button>
            </div>
          </>
        ) : (
          <>
            <h3 id="import-dialog-title" className="mb-2 flex items-center gap-2 text-base font-semibold"><Icon name="upload" size={17} />导入确认</h3>
            <p className="mb-3 text-sm text-ink-soft">文件 {fileName}：校验通过（schema / 版本 / checksum）。</p>
            <ul className="space-y-1 text-sm text-ink-soft">
              {(() => {
                const fileCounts = countOf(bundle);
                return (
                  <>
                    <li>节点 {fileCounts.nodes} · 边 {fileCounts.edges} · 状态 {fileCounts.states}</li>
                    <li>批次 {fileCounts.batches} · 测量 {fileCounts.quizSessions} · 自述 {fileCounts.selfReports} · 书签 {fileCounts.bookmarks}</li>
                  </>
                );
              })()}
            </ul>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={dismiss}>取消</Button>
              <Button variant="secondary" size="sm" loading={busy} onClick={onStartMerge}>合并导入</Button>
              <Button variant="primary" size="sm" loading={busy} onClick={onOverwrite}>覆盖导入</Button>
            </div>
          </>
        )}
      </Card>
  );
}
