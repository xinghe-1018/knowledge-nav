import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import type { BackupRow } from '@/services/persistence/db';

export interface RestoreBackupDialogProps {
  busy: boolean;
  rows: BackupRow[];
  message: string | null;
  onRestore: (id: string) => void;
  onClose: () => void;
}

/** 恢复覆盖前备份（审计 MINOR-15；M8.2 原样搬出）。 */
export function RestoreBackupDialog({ busy, rows, message, onRestore, onClose }: RestoreBackupDialogProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="恢复覆盖前备份">
      <div className="anim-fade absolute inset-0 bg-ink/25" onClick={onClose} />
      <Card className="anim-pop relative z-10 w-full max-w-md shadow-pop">
        <h3 className="mb-2 flex items-center gap-2 text-base font-semibold"><Icon name="refresh" size={17} />恢复覆盖前备份</h3>
        <p className="mb-3 text-sm text-ink-soft">覆盖导入 / 恢复前会自动备份工作副本，保留最近 3 份。选一份恢复；恢复前的当前状态也会再备份，可继续撤销。</p>
        {message ? <p className="mb-3 rounded-md bg-sunken px-3 py-2 text-xs leading-5 text-ink-soft">{message}</p> : null}
        {rows.length > 0 ? (
          <ul className="mb-4 max-h-64 space-y-2 overflow-auto pr-1">
            {rows.map((row) => (
              <li key={row.id} className="flex items-center justify-between gap-3 rounded-md border border-line px-3 py-2">
                <div className="text-xs leading-5">
                  <p className="font-medium text-ink">{new Date(row.at).toLocaleString()}</p>
                  <p className="text-muted">{row.bundle.nodes.length} 节点 · {row.bundle.edges.length} 边</p>
                </div>
                <Button variant="secondary" size="sm" loading={busy} onClick={() => onRestore(row.id)}>恢复</Button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex justify-end">
          <Button variant="ghost" size="sm" onClick={onClose}>关闭</Button>
        </div>
      </Card>
    </div>
  );
}
