import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Modal, useModalDismiss } from '@/components/ui/Modal';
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
    <Modal labelledBy="restore-backup-dialog-title" onClose={onClose}>
      <RestoreBackupBody busy={busy} rows={rows} message={message} onRestore={onRestore} />
    </Modal>
  );
}

function RestoreBackupBody({ busy, rows, message, onRestore }: Omit<RestoreBackupDialogProps, 'onClose'>) {
  const dismiss = useModalDismiss();
  return (
      <Card className="anim-pop relative z-10 w-full max-w-md shadow-pop">
        <h3 id="restore-backup-dialog-title" className="mb-3 flex items-center gap-2 text-base font-semibold"><Icon name="refresh" size={17} />恢复覆盖前备份</h3>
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
          <Button variant="ghost" size="sm" onClick={dismiss}>关闭</Button>
        </div>
      </Card>
  );
}
