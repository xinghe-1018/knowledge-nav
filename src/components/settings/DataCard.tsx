import { useEffect, useRef, useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { useCognitionStore, cognitionSnapshot } from '@/stores/cognitionStore';
import { useViewStore } from '@/stores/viewStore';
import { useBookmarkStore } from '@/stores/bookmarkStore';
import { useAssistantStore } from '@/stores/assistantStore';
import { buildExportBundle, exportFileName, verifyExportBundle } from '@/services/persistence/exportImport';
import { planMerge, applyOverwrite, listBackups, restoreFromBackup, type MergeConflict } from '@/services/persistence/mergeEngine';
import type { BackupRow } from '@/services/persistence/db';
import { clearWorkspace } from '@/services/persistence/db';
import { runExclusiveWorkspaceWrite } from '@/services/persistence/autoSave';
import { canPickDirectory, canPickSaveFile, chooseDefaultDirectory, clearDefaultDirectory, getDefaultDirectory, saveBlob, saveBlobAs } from '@/services/fileTarget';
import { clearTermBriefMemory } from '@/services/termLookup';
import type { ExportBundle } from '@/types';
import { describeSave } from './shared';
import { ImportDialog, type MergeReviewState } from './ImportDialog';
import { ClearDialog } from './ClearDialog';
import { RestoreBackupDialog } from './RestoreBackupDialog';

/**
 * 数据分组（M8.2）：导出 / 另存为 / 导入（合并 / 覆盖 + 冲突逐项裁决）/ 清空两步确认 / 恢复备份 /
 * 默认保存位置。所有逻辑与旧设置页「数据」卡一致，只是收进一个 tab。
 */
export function DataCard() {
  const resetCognition = useCognitionStore((s) => s.resetCognition);
  const nodes = useCognitionStore((s) => s.nodes);
  const edges = useCognitionStore((s) => s.edges);
  const states = useCognitionStore((s) => s.states);
  const batches = useCognitionStore((s) => s.batches);
  const quizSessions = useCognitionStore((s) => s.quizSessions);
  const selfReports = useCognitionStore((s) => s.selfReports);
  const bookmarks = useBookmarkStore((s) => s.bookmarks);

  const [exportState, setExportState] = useState<{ busy: boolean; message: string | null }>({ busy: false, message: null });
  const [importState, setImportState] = useState<{ busy: boolean; message: string | null; bundle: ExportBundle | null; fileName: string | null }>({ busy: false, message: null, bundle: null, fileName: null });
  const [mergeReview, setMergeReview] = useState<MergeReviewState | null>(null);
  const [backupState, setBackupState] = useState<{ open: boolean; busy: boolean; rows: BackupRow[]; message: string | null }>({ open: false, busy: false, rows: [], message: null });
  const [clearStep, setClearStep] = useState(0);
  const [saveTarget, setSaveTarget] = useState<{ name: string | null; canDir: boolean; canAs: boolean }>({ name: null, canDir: false, canAs: false });
  const fileRef = useRef<HTMLInputElement | null>(null);
  /** 打开文件选择器前的「导入」按钮。原生文件框关闭后焦点可能落在隐藏 input 上，不能靠 activeElement。 */
  const importOpenerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    let alive = true;
    void getDefaultDirectory().then((handle) => {
      if (!alive) return;
      setSaveTarget({ name: handle?.name ?? null, canDir: canPickDirectory(), canAs: canPickSaveFile() });
    });
    return () => { alive = false; };
  }, []);

  const counts = {
    nodes: Object.keys(nodes).length,
    edges: edges.length,
    states: Object.keys(states).length,
    batches: Object.keys(batches).length,
    quizSessions: Object.keys(quizSessions).length,
    selfReports: selfReports.length,
    bookmarks: bookmarks.length,
  };

  const openBackups = async () => {
    setBackupState({ open: true, busy: true, rows: [], message: null });
    try {
      const rows = await listBackups();
      setBackupState({ open: true, busy: false, rows, message: rows.length === 0 ? '尚无覆盖前备份（覆盖导入或恢复时自动生成，保留最近 3 份）。' : null });
    } catch (caught) {
      setBackupState({ open: true, busy: false, rows: [], message: '读取备份失败：' + (caught instanceof Error ? caught.message : String(caught)) });
    }
  };

  const doRestore = async (id: string) => {
    setBackupState((s) => ({ ...s, busy: true, message: null }));
    try {
      await restoreFromBackup(id);
      const rows = await listBackups();
      setBackupState({ open: true, busy: false, rows, message: '已恢复到该备份（恢复前的状态也已自动备份，可再次撤销）。' });
    } catch (caught) {
      setBackupState((s) => ({ ...s, busy: false, message: '恢复失败：' + (caught instanceof Error ? caught.message : String(caught)) }));
    }
  };

  /** mode='as' = 这次临时选位置（浏览器另存为）；默认走「默认保存位置」，没设则下载。 */
  const exportNow = async (mode: 'default' | 'as' = 'default') => {
    setExportState({ busy: true, message: null });
    try {
      const bundle = await buildExportBundle(cognitionSnapshot(), useViewStore.getState().stack, { bookmarks });
      const name = exportFileName(Date.now());
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const result = mode === 'as' ? await saveBlobAs(blob, name, 'knowledge-nav 备份') : await saveBlob(blob, name);
      const detail = '（' + bundle.nodes.length + ' 节点，checksum 已计算；只含学习数据，不含设置与 apiKey）';
      setExportState({ busy: false, message: describeSave(result, name) + detail + (result.error ? ' ' + result.error : '') });
    } catch (caught) {
      setExportState({ busy: false, message: caught instanceof Error ? caught.message : String(caught) });
    }
  };

  const changeSaveTarget = async () => {
    setSaveTarget((prev) => ({ ...prev, canDir: canPickDirectory() }));
    const handle = await chooseDefaultDirectory();
    if (handle === null) {
      setExportState({ busy: false, message: '没有更改（浏览器不支持选文件夹，或你在选择框里取消了）。' });
      return;
    }
    setSaveTarget({ name: handle.name, canDir: canPickDirectory(), canAs: canPickSaveFile() });
    setExportState({ busy: false, message: '默认保存位置已改为「' + handle.name + '」：之后的导出与生成内容都会直接写进这个文件夹。' });
  };

  const resetSaveTarget = async () => {
    await clearDefaultDirectory();
    setSaveTarget((prev) => ({ ...prev, name: null }));
    setExportState({ busy: false, message: '默认保存位置已恢复为浏览器下载目录。' });
  };

  const pickImportFile = (opener: HTMLElement | null) => {
    importOpenerRef.current = opener;
    fileRef.current?.click();
  };

  const onFileChosen = async (file: File | undefined) => {
    if (file === undefined) return;
    setImportState({ busy: true, message: null, bundle: null, fileName: file.name });
    try {
      const text = await file.text();
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { throw new Error('不是合法的 JSON 文件'); }
      const result = await verifyExportBundle(parsed);
      if (!result.ok) {
        setImportState({ busy: false, message: '导入失败（' + result.code + '）：' + result.message, bundle: null, fileName: file.name });
        return;
      }
      setImportState({ busy: false, message: null, bundle: result.bundle, fileName: file.name });
    } catch (caught) {
      setImportState({ busy: false, message: caught instanceof Error ? caught.message : String(caught), bundle: null, fileName: file.name });
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const localMergeState = () => ({ snapshot: cognitionSnapshot(), viewStack: useViewStore.getState().stack, bookmarks });

  const applyMerged = async (mergeResult: ReturnType<typeof planMerge>) => {
    const mergedBundle = await buildExportBundle(mergeResult.merged.snapshot, mergeResult.merged.viewStack, { bookmarks: mergeResult.merged.bookmarks, assistant: mergeResult.merged.assistant });
    await applyOverwrite(mergedBundle);
    const conflictCount = mergeResult.conflicts.length;
    setImportState({
      busy: false,
      message: '已合并：新增 ' + mergeResult.summary.addedNodes + ' 节点 / 合并 ' + mergeResult.summary.mergedNodes + ' 节点 / 新增 ' + mergeResult.summary.addedSessions + ' 次测量 / 新增 ' + mergeResult.summary.addedBookmarks + ' 条书签' + (conflictCount > 0 ? '（' + conflictCount + ' 项冲突已按你的选择裁决）' : '（无冲突）'),
      bundle: null,
      fileName: null,
    });
    setMergeReview(null);
  };

  // H13：合并先预览，有同级同时刻冲突 → 进冲突确认屏，逐项由用户裁决后再落库。
  const startMerge = async () => {
    const bundle = importState.bundle;
    if (bundle === null) return;
    setImportState((prev) => ({ ...prev, busy: true, message: null }));
    try {
      const result = planMerge(localMergeState(), bundle);
      if (result.conflicts.length > 0) {
        setMergeReview({
          conflicts: result.conflicts as MergeConflict[],
          resolutions: Object.fromEntries(result.conflicts.map((conflict) => [conflict.nodeId + '|' + conflict.field, 'incoming' as const])),
        });
        setImportState((prev) => ({ ...prev, busy: false }));
        return;
      }
      await applyMerged(result);
    } catch (caught) {
      setImportState((prev) => ({ ...prev, busy: false, message: caught instanceof Error ? caught.message : String(caught) }));
    }
  };

  const confirmMerge = async () => {
    const bundle = importState.bundle;
    if (bundle === null || mergeReview === null) return;
    setImportState((prev) => ({ ...prev, busy: true, message: null }));
    try {
      await applyMerged(planMerge(localMergeState(), bundle, mergeReview.resolutions));
    } catch (caught) {
      setImportState((prev) => ({ ...prev, busy: false, message: caught instanceof Error ? caught.message : String(caught) }));
    }
  };

  const applyOverwriteImport = async () => {
    const bundle = importState.bundle;
    if (bundle === null) return;
    setImportState((prev) => ({ ...prev, busy: true, message: null }));
    try {
      await applyOverwrite(bundle);
      setImportState({ busy: false, message: '已覆盖导入（旧数据自动备份 3 份，apiKey 保留本机）', bundle: null, fileName: null });
      setMergeReview(null);
    } catch (caught) {
      setImportState((prev) => ({ ...prev, busy: false, message: caught instanceof Error ? caught.message : String(caught) }));
    }
  };

  const clearNow = async () => {
    setClearStep(0);
    try {
      await runExclusiveWorkspaceWrite(async () => {
        // 先确认库清空成功，再复位内存；不能先清 UI 而让失败/在途的自动保存写回来。
        await clearWorkspace();
        resetCognition();
        useViewStore.getState().resetStack();
        useBookmarkStore.getState().clear();
        useAssistantStore.getState().clear();
        clearTermBriefMemory();
      });
      setImportState((prev) => ({ ...prev, message: '工作副本已清空。' }));
    } catch (caught) {
      setImportState((prev) => ({
        ...prev,
        message: '清空失败：' + (caught instanceof Error ? caught.message : String(caught)),
      }));
    }
  };

  const closeImport = () => {
    setMergeReview(null);
    setImportState((prev) => ({ ...prev, bundle: null }));
  };

  return (
    <Card>
      <h2 className="mb-4 flex items-center gap-2 text-base font-semibold"><Icon name="chest" size={16} className="text-accent" />数据</h2>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" loading={exportState.busy} icon={<Icon name="download" size={14} />} onClick={() => void exportNow('default')}>导出</Button>
        <Button variant="ghost" size="sm" icon={<Icon name="external" size={14} />} onClick={() => void exportNow('as')}>另存到其他位置…</Button>
        <Button variant="secondary" size="sm" loading={importState.busy} icon={<Icon name="upload" size={14} />} onClick={(event) => pickImportFile(event.currentTarget)}>导入</Button>
        <Button variant="ghost" size="sm" className="text-danger" icon={<Icon name="trash" size={14} />} onClick={() => setClearStep(1)}>清空工作副本</Button>
        <Button variant="ghost" size="sm" icon={<Icon name="refresh" size={14} />} onClick={() => void openBackups()}>恢复备份</Button>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-line bg-sunken/60 px-3 py-2">
        <Icon name="download" size={14} className="text-accent" />
        <span className="text-xs text-muted">默认保存位置</span>
        <span className="text-xs font-medium text-ink-soft">{saveTarget.name === null ? '浏览器下载目录' : '文件夹「' + saveTarget.name + '」'}</span>
        {saveTarget.canDir ? (
          <>
            <Button variant="ghost" size="sm" onClick={() => void changeSaveTarget()}>{saveTarget.name === null ? '选择文件夹…' : '更改…'}</Button>
            {saveTarget.name !== null ? <Button variant="ghost" size="sm" onClick={() => void resetSaveTarget()}>恢复下载目录</Button> : null}
          </>
        ) : (
          <span className="text-xs text-muted">（不支持选文件夹）</span>
        )}
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        className="sr-only"
        aria-label="选择导入文件"
        onChange={(e) => void onFileChosen(e.target.files?.[0])}
      />
      {exportState.message ? <p className="mt-3 rounded-md bg-sunken px-3 py-2 text-xs leading-5 text-ink-soft">{exportState.message}</p> : null}
      {importState.message ? <p className="mt-3 rounded-md bg-sunken px-3 py-2 text-xs leading-5 text-ink-soft">{importState.message}</p> : null}
      <p className="mt-3 text-xs leading-5 text-muted">
        当前工作副本：{counts.nodes} 节点 · {counts.edges} 边 · {counts.states} 状态记录 · {counts.batches} 候选批 · {counts.quizSessions} 次测量 · {counts.selfReports} 份自述 · {counts.bookmarks} 条书签。
      </p>
      <p className="mt-1 text-xs leading-5 text-muted">
        存储地址：{typeof window === 'undefined' ? '' : window.location.origin}
      </p>

      {importState.bundle !== null ? (
        <ImportDialog
          bundle={importState.bundle}
          fileName={importState.fileName}
          busy={importState.busy}
          mergeReview={mergeReview}
          nodes={nodes}
          returnFocusTo={importOpenerRef.current}
          onCancel={closeImport}
          onBackToConfirm={() => setMergeReview(null)}
          onStartMerge={() => void startMerge()}
          onConfirmMerge={() => void confirmMerge()}
          onOverwrite={() => void applyOverwriteImport()}
          onPickResolution={(key, value) => setMergeReview((prev) => prev === null ? prev : { ...prev, resolutions: { ...prev.resolutions, [key]: value } })}
        />
      ) : null}

      {clearStep > 0 ? (
        <ClearDialog step={clearStep} onCancel={() => setClearStep(0)} onNext={() => setClearStep(2)} onConfirm={() => void clearNow()} />
      ) : null}

      {backupState.open ? (
        <RestoreBackupDialog
          busy={backupState.busy}
          rows={backupState.rows}
          message={backupState.message}
          onRestore={(id) => void doRestore(id)}
          onClose={() => setBackupState((s) => ({ ...s, open: false }))}
        />
      ) : null}
    </Card>
  );
}
