import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';

export interface ClearDialogProps {
  /** 1 = 第一次确认，2 = 第二次确认（点下去立即执行）。 */
  step: number;
  onCancel: () => void;
  onNext: () => void;
  onConfirm: () => void;
}

/** 清空工作副本的两步确认（M8.2 原样搬出，不可撤销的破坏性操作保留两道闸）。 */
export function ClearDialog({ step, onCancel, onNext, onConfirm }: ClearDialogProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="清空确认">
      <div className="anim-fade absolute inset-0 bg-ink/25" onClick={onCancel} />
      <Card className="anim-pop relative z-10 w-full max-w-sm shadow-pop">
        <h3 className="mb-2 flex items-center gap-2 text-base font-semibold text-danger"><Icon name="alert" size={17} />{step === 1 ? '清空工作副本？' : '再次确认清空'}</h3>
        <p className="text-sm text-ink-soft">
          {step === 1 ? '将删除所有节点、边、状态、候选批与测量记录（设置与备份保留）。此操作不可撤销。' : '这是第二次确认。点击「确认清空」后立即执行，无法恢复。'}
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onCancel}>取消</Button>
          {step === 1 ? (
            <Button variant="danger" size="sm" onClick={onNext}>继续</Button>
          ) : (
            <Button variant="danger" size="sm" onClick={onConfirm}>确认清空</Button>
          )}
        </div>
      </Card>
    </div>
  );
}
