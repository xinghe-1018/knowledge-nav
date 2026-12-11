import { useEffect, useRef, useState } from 'react';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Field, TextInput, Select, Toggle } from '@/components/ui/Field';
import { PROVIDER_PRESETS, getProviderPreset, applyProviderPreset } from '@/lib/providers';
import { useSettingsStore, getSettings } from '@/stores/settingsStore';
import { useCognitionStore, cognitionSnapshot } from '@/stores/cognitionStore';
import { useViewStore } from '@/stores/viewStore';
import { useBookmarkStore } from '@/stores/bookmarkStore';
import { costLedger } from '@/services/llm/cost';
import { llmCache } from '@/services/llm/cache';
import { llmGateway } from '@/services/llm/gateway';
import { fetchModelList } from '@/services/llm/models';
import { proxyWasUsed } from '@/services/llm/transport';
import { buildExportBundle, exportFileName, verifyExportBundle } from '@/services/persistence/exportImport';
import { planMerge, applyOverwrite, listBackups, restoreFromBackup, type MergeConflict } from '@/services/persistence/mergeEngine';
import type { BackupRow } from '@/services/persistence/db';
import { clearWorkspace } from '@/services/persistence/db';
import { canPickDirectory, canPickSaveFile, chooseDefaultDirectory, clearDefaultDirectory, getDefaultDirectory, saveBlob, saveBlobAs, type SaveResult } from '@/services/fileTarget';
import { clearTermBriefMemory } from '@/services/termLookup';
import type { ExportBundle, Settings, Theme } from '@/types';

function fmt(n: number): string { return n < 1000 ? String(n) : (n / 1000).toFixed(1) + 'K'; }

function countOf(bundle: Pick<ExportBundle, 'nodes' | 'edges' | 'states' | 'batches' | 'quizSessions' | 'selfReports' | 'bookmarks'>) {
  return {
    nodes: bundle.nodes.length,
    edges: bundle.edges.length,
    states: bundle.states.length,
    batches: bundle.batches.length,
    quizSessions: bundle.quizSessions.length,
    selfReports: bundle.selfReports.length,
    bookmarks: bundle.bookmarks?.length ?? 0,
  };
}

/** 保存回执的中文说明（默认文件夹 / 本次位置 / 下载目录三种）。 */
function describeSave(result: SaveResult, filename: string): string {
  if (result.where === 'directory') return '已保存到默认文件夹「' + (result.target ?? '') + '」/' + filename;
  if (result.where === 'picker') return result.error ? '已取消保存' : '已保存到 ' + (result.target ?? filename);
  return '已下载 ' + filename;
}

/** 设置页（§9.7，M4 接线）：模型 / 学习参数 / 数据（真实导出导入）/ 成本。 */
export function SettingsPage() {
  const settings = useSettingsStore();
  const update = useSettingsStore((s) => s.update);
  const resetCognition = useCognitionStore((s) => s.resetCognition);
  const nodes = useCognitionStore((s) => s.nodes);
  const edges = useCognitionStore((s) => s.edges);
  const states = useCognitionStore((s) => s.states);
  const batches = useCognitionStore((s) => s.batches);
  const quizSessions = useCognitionStore((s) => s.quizSessions);
  const selfReports = useCognitionStore((s) => s.selfReports);
  const bookmarks = useBookmarkStore((s) => s.bookmarks);

  const [error, setError] = useState<string | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [testState, setTestState] = useState<{ busy: boolean; message: string | null }>({ busy: false, message: null });
  const [modelsState, setModelsState] = useState<{ busy: boolean; list: string[] | null; error: string | null; at: number | null; mock: boolean }>({ busy: false, list: null, error: null, at: null, mock: false });
  const [exportState, setExportState] = useState<{ busy: boolean; message: string | null }>({ busy: false, message: null });
  const [importState, setImportState] = useState<{ busy: boolean; message: string | null; bundle: ExportBundle | null; fileName: string | null }>({ busy: false, message: null, bundle: null, fileName: null });
  const [mergeReview, setMergeReview] = useState<{ conflicts: MergeConflict[]; resolutions: Record<string, 'local' | 'incoming'> } | null>(null);
  const [backupState, setBackupState] = useState<{ open: boolean; busy: boolean; rows: BackupRow[]; message: string | null }>({ open: false, busy: false, rows: [], message: null });
  const [clearStep, setClearStep] = useState(0);
  const [entries, setEntries] = useState(() => costLedger.list());
  const [cacheCount, setCacheCount] = useState(() => llmCache.size());
  const [cacheNote, setCacheNote] = useState<string | null>(null);
  const [saveTarget, setSaveTarget] = useState<{ name: string | null; canDir: boolean; canAs: boolean }>({ name: null, canDir: false, canAs: false });
  const [generatedState, setGeneratedState] = useState<{ busy: boolean; message: string | null }>({ busy: false, message: null });
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const timer = setInterval(() => { setEntries([...costLedger.list()]); setCacheCount(llmCache.size()); }, 1200);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let alive = true;
    void getDefaultDirectory().then((handle) => {
      if (!alive) return;
      setSaveTarget({ name: handle?.name ?? null, canDir: canPickDirectory(), canAs: canPickSaveFile() });
    });
    return () => { alive = false; };
  }, []);

  // 换厂商/端点/密钥后旧列表立即失效，避免拿别家的模型列表选本家的模型
  useEffect(() => {
    setModelsState({ busy: false, list: null, error: null, at: null, mock: false });
  }, [settings.provider, settings.baseUrl, settings.apiKey]);

  const set = (patch: Partial<Settings>) => {
    try { update(patch); setError(null); } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
  };

  const totals = costLedger.totals();
  const used = totals.promptTokens + totals.completionTokens;
  const hitRate = totals.calls > 0 ? Math.round((totals.cacheHits / totals.calls) * 100) : 0;
  const tasks = [...new Set(entries.map((e) => e.task))].sort();
  const counts = {
    nodes: Object.keys(nodes).length,
    edges: edges.length,
    states: Object.keys(states).length,
    batches: Object.keys(batches).length,
    quizSessions: Object.keys(quizSessions).length,
    selfReports: selfReports.length,
    bookmarks: bookmarks.length,
  };
  const cacheHint = settings.mockMode
    ? '当前是 mock 模式：不写生成缓存（也不烧 token）；关掉 mock 改用真模型后，这里才会累计。'
    : '命中就省掉这次调用、不烧 token；只想让某一个节点换新内容，用那个节点的「重新生成」即可，不必清缓存。换模型或改 Prompt 版本会自动换键，旧缓存不再命中。';

  const clearCache = () => {
    const before = llmCache.size();
    llmCache.clear();
    setCacheCount(0);
    setCacheNote(before === 0 ? '缓存本来就是空的。' : '已清空 ' + before + ' 条生成缓存；已生成过的节点下次打开会重新生成（会消耗 token）。');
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

  /** 把已生成的内容（节点正文 + 术语/候选/题目缓存）导成一个 JSON，位置同上。 */
  const exportGenerated = async (mode: 'default' | 'as' = 'default') => {
    setGeneratedState({ busy: true, message: null });
    try {
      const rows = Object.values(nodes).filter((node) => node.content !== undefined);
      const cacheRows = llmCache.entries();
      const payload = {
        app: 'knowledge-nav',
        kind: 'generated-content',
        exportedAt: new Date().toISOString(),
        note: '节点正文来自工作副本；cache 是「生成缓存」里的原始输出（节点正文 / 术语 / 候选 / 题目）。',
        nodes: rows.map((node) => ({
          id: node.id,
          label: node.label,
          canonicalKey: node.canonicalKey,
          granularity: node.granularity,
          parentIds: node.parentIds,
          summary: node.summary ?? null,
          content: node.content ?? null,
        })),
        cache: cacheRows,
      };
      const name = exportFileName(Date.now()).replace(/^knowledge-nav-/, 'knowledge-nav-生成内容-');
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const result = mode === 'as' ? await saveBlobAs(blob, name, '生成内容导出') : await saveBlob(blob, name);
      setGeneratedState({ busy: false, message: describeSave(result, name) + '（' + rows.length + ' 个节点正文 · ' + cacheRows.length + ' 条缓存）' + (result.error ? ' ' + result.error : '') });
    } catch (caught) {
      setGeneratedState({ busy: false, message: '导出失败：' + (caught instanceof Error ? caught.message : String(caught)) });
    }
  };

  const pickImportFile = () => fileRef.current?.click();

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
    const mergedBundle = await buildExportBundle(mergeResult.merged.snapshot, mergeResult.merged.viewStack, { bookmarks: mergeResult.merged.bookmarks });
    await applyOverwrite(mergedBundle);
    const c = mergeResult.conflicts.length;
    setImportState({
      busy: false,
      message: '已合并：新增 ' + mergeResult.summary.addedNodes + ' 节点 / 合并 ' + mergeResult.summary.mergedNodes + ' 节点 / 新增 ' + mergeResult.summary.addedSessions + ' 次测量 / 新增 ' + mergeResult.summary.addedBookmarks + ' 条书签' + (c > 0 ? '（' + c + ' 项冲突已按你的选择裁决）' : '（无冲突）'),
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
          conflicts: result.conflicts,
          resolutions: Object.fromEntries(result.conflicts.map((c) => [c.nodeId + '|' + c.field, 'incoming' as const])),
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

  const refreshModels = async () => {
    setModelsState((prev) => ({ ...prev, busy: true, error: null }));
    try {
      const result = await fetchModelList(getSettings());
      setModelsState({ busy: false, list: result.models, error: null, at: result.fetchedAt, mock: result.mock });
      return result;
    } catch (caught) {
      setModelsState((prev) => ({ ...prev, busy: false, error: caught instanceof Error ? caught.message : String(caught) }));
      return null;
    }
  };

  const testConnection = async () => {
    if (settings.mockMode) {
      const result = await refreshModels();
      setTestState({ busy: false, message: 'mock 模式：无需真实连接，T1–T10 全部走确定性 fixtures。' + (result !== null ? '已刷出 ' + result.models.length + ' 个 mock 模型。' : '') });
      return;
    }
    setTestState({ busy: true, message: null });
    try {
      await llmGateway.run('T7', { termKey: '连接测试', label: '连接测试', context: '设置页连通性检查' });
      const result = await refreshModels();
      setTestState({ busy: false, message: '连接成功：真实模型已返回一次 T7 调用。' + (result !== null ? '已拉取 ' + result.models.length + ' 个可访问模型，点胶囊即可选用。' : '') + (proxyWasUsed() ? '（该端点不允许浏览器直连，已自动经本机同源代理转发）' : '') });
    } catch (caught) {
      setTestState({ busy: false, message: '连接失败：' + (caught instanceof Error ? caught.message : String(caught)) });
    }
  };

  const clearNow = async () => {
    setClearStep(0);
    resetCognition();
    useViewStore.getState().resetStack();
    useBookmarkStore.getState().clear();
    clearTermBriefMemory();
    await clearWorkspace();
  };

  return (
    <div>
      <PageHeader eyebrow="配置" title="设置" subtitle="模型、学习参数、数据与成本。所有设置仅存本机；导出文件只含学习数据，不含设置与 apiKey。" />
      {error ? <div className="mb-4 rounded-md border border-danger/30 bg-danger-soft px-4 py-2.5 text-sm text-danger" role="alert">{error}</div> : null}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* 模型 */}
        <Card>
          <h2 className="mb-4 flex items-center gap-2 text-base font-semibold"><Icon name="settings" size={16} className="text-accent" />模型</h2>
          <div className="space-y-4">
            <Field label="厂商预设（OpenAI 兼容）" htmlFor="provider" hint={getProviderPreset(settings.provider).hint}>
              <Select id="provider" value={settings.provider} onChange={(e) => set(applyProviderPreset(e.target.value))}>
                {PROVIDER_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </Select>
            </Field>
            <Field label="Base URL" htmlFor="baseUrl" hint="任何 OpenAI 兼容端点皆可（/v1 + chat/completions 协议）；mock 下也可先预填">
              <TextInput id="baseUrl" value={settings.baseUrl} onChange={(e) => set({ baseUrl: e.target.value })} />
            </Field>
            <Field label="API Key" htmlFor="apiKey" hint={settings.mockMode ? 'mock 模式不会用到密钥；可先填好，关掉 mock 即生效' : '仅存本机；明文输入有泄漏风险，导出永不含密钥'}>
              <div className="flex gap-2">
                <TextInput id="apiKey" type={showKey ? 'text' : 'password'} value={settings.apiKey} onChange={(e) => set({ apiKey: e.target.value })} placeholder="sk-…" className="flex-1" />
                <Button variant="secondary" size="md" onClick={() => setShowKey((v) => !v)} aria-label={showKey ? '隐藏密钥' : '显示密钥'} icon={<Icon name="eye" size={15} />} />
              </div>
            </Field>
            <Field label="Model" htmlFor="model" hint="填该厂商的模型 id；测试连接成功后会刷出可访问模型列表，点胶囊即选用">
              <TextInput id="model" value={settings.model} onChange={(e) => set({ model: e.target.value })} />
            </Field>
            {modelsState.list !== null ? (
              <div className="space-y-2 rounded-md bg-sunken px-3 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-ink">可访问模型 {modelsState.list.length} 个{modelsState.mock ? '（mock 列表）' : ''}</p>
                </div>
                <div className="flex flex-wrap gap-1.5" role="listbox" aria-label="可访问模型列表">
                  {modelsState.list.map((id) => (
                    <button
                      key={id}
                      type="button"
                      role="option"
                      aria-selected={id === settings.model}
                      onClick={() => set({ model: id })}
                      className={[
                        'capsule rounded-full border px-2.5 py-1 text-xs transition-colors duration-150',
                        id === settings.model ? 'border-accent bg-accent/10 font-medium text-accent' : 'border-line bg-surface text-ink-soft hover:border-line-strong',
                      ].join(' ')}
                    >
                      {id}
                    </button>
                  ))}
                </div>
                {modelsState.at !== null ? <p className="text-[11px] text-muted">拉取于 {new Date(modelsState.at).toLocaleTimeString()}</p> : null}
                {!modelsState.list.includes(settings.model) ? <p className="text-xs text-warning">当前 Model「{settings.model}」不在列表里：可能无权限或 id 有误。</p> : null}
              </div>
            ) : null}
            {modelsState.error !== null ? <p className="text-xs text-danger" role="alert">{modelsState.error}</p> : null}
            <div className="flex items-center justify-between rounded-md bg-sunken px-3 py-2.5">
              <div>
                <p className="text-sm font-medium text-ink">mock 模式</p>
              </div>
              <Toggle checked={settings.mockMode} onChange={(v) => set({ mockMode: v })} label="mock 模式" />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="secondary" size="sm" loading={testState.busy} icon={<Icon name="zap" size={14} />} onClick={() => void testConnection()}>
                测试连接
              </Button>
              <Button variant="ghost" size="sm" loading={modelsState.busy} icon={<Icon name="refresh" size={14} />} onClick={() => void refreshModels()}>
                刷新模型列表
              </Button>
              {testState.message ? <span className="max-w-full text-xs text-muted">{testState.message}</span> : null}
            </div>
          </div>
        </Card>

        {/* 学习参数 */}
        <Card>
          <h2 className="mb-4 flex items-center gap-2 text-base font-semibold"><Icon name="gauge" size={16} className="text-accent" />学习参数</h2>
          <div className="space-y-4">
            <Field label="每批候选数" htmlFor="candidateCount" hint="每个节点右侧一次列出几个下一站关键词。范围 3–8，默认 5 = 下钻 2 + 横向 2 + 随机 1">
              <Select id="candidateCount" value={settings.candidateCount} onChange={(e) => set({ candidateCount: Number(e.target.value) })}>
                {[3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n}</option>)}
              </Select>
            </Field>
            <Field label="小测量最多题数" htmlFor="quizMax" hint="入口自适应小测的题量上限（不是固定题数）。范围 3–20，默认 8；够了会提前结束">
              <Select id="quizMax" value={settings.quizMaxQuestions} onChange={(e) => set({ quizMaxQuestions: Number(e.target.value) })}>
                {[3, 4, 5, 6, 7, 8, 9, 10, 12, 16, 20].map((n) => <option key={n} value={n}>{n}</option>)}
              </Select>
            </Field>
            <Field label="方向细分深度上限" htmlFor="maxDepth" hint="入口第 1 步能往下点几层方向，例如 计算机 › 人工智能 › 机器学习。1–4，默认 3">
              <Select id="maxDepth" value={settings.directionMaxDepth} onChange={(e) => set({ directionMaxDepth: Number(e.target.value) })}>
                {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} 层</option>)}
              </Select>
            </Field>
            <Field label="置信度算法" htmlFor="confidenceMode" hint="怎么从答题估计你的掌握程度：Elo 答一题更新一次（默认），BKT 用答对率推掌握概率">
              <Select id="confidenceMode" value={settings.confidenceMode} onChange={(e) => set({ confidenceMode: e.target.value as Settings['confidenceMode'] })}>
                <option value="elo">Elo 在线校准</option>
                <option value="bkt">BKT 贝叶斯追踪</option>
              </Select>
            </Field>
            <Field label="主题" htmlFor="theme" hint="只改观感，不改任何数据；切换立即生效，刷新后保留">
              <Select id="theme" value={settings.theme} onChange={(e) => set({ theme: e.target.value as Theme })}>
                {/* 名字要对着真实像素取：亮色是米黄纸 + 橄榄墨字，暗色是深苔绿 + 米黄字，
                     既不是「纸白」也不是「墨黑」（用户 m10350「主题名称现在不符合了」）。
                    枚举值 light/dark 不动——导出文件与旧存档里存的是它，改的只是显示名。 */}
                <option value="light">暖纸（米黄纸底 · 橄榄墨字）</option>
                <option value="dark">夜营（深苔绿底 · 米黄字）</option>
              </Select>
            </Field>
          </div>
        </Card>

        {/* 数据 */}
        <Card>
          <h2 className="mb-4 flex items-center gap-2 text-base font-semibold"><Icon name="chest" size={16} className="text-accent" />数据</h2>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" loading={exportState.busy} icon={<Icon name="download" size={14} />} onClick={() => void exportNow('default')}>导出</Button>
            <Button variant="ghost" size="sm" icon={<Icon name="external" size={14} />} onClick={() => void exportNow('as')}>另存到其他位置…</Button>
            <Button variant="secondary" size="sm" loading={importState.busy} icon={<Icon name="upload" size={14} />} onClick={pickImportFile}>导入</Button>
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
              <span className="text-xs text-muted">（这个浏览器不支持选文件夹，导出会走下载目录）</span>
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
            存储地址：{typeof window === 'undefined' ? '' : window.location.origin}（学习数据按地址隔离，换端口或换浏览器会另起一份；换地址用导出 / 导入）
          </p>
        </Card>

        {/* 成本 */}
        <Card>
          <h2 className="mb-4 flex items-center gap-2 text-base font-semibold"><Icon name="scroll" size={16} className="text-accent" />成本（累计·跨刷新保留）</h2>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => { costLedger.reset(); setError(null); }}>清零</Button>
          <div className="mb-4 grid grid-cols-3 gap-3 text-center">
            <div className="rounded-md bg-sunken py-3">
              <p className="text-lg font-semibold tabular-nums text-ink">{fmt(used)}</p>
              <p className="text-xs text-muted">token 累计</p>
            </div>
            <div className="rounded-md bg-sunken py-3">
              <p className="text-lg font-semibold tabular-nums text-ink">{hitRate}%</p>
              <p className="text-xs text-muted">缓存命中</p>
            </div>
            <div className="rounded-md bg-sunken py-3">
              <p className="text-lg font-semibold tabular-nums text-ink">{totals.calls}</p>
              <p className="text-xs text-muted">调用次数</p>
            </div>
          </div>
          {/* 用户 m07597：不做预算告警——token 记账是为了跨刷新保留、下次复用缓存少烧 token，不是拿来卡额度的 */}
          {tasks.length > 0 ? (
            <table className="w-full text-sm">
              <thead><tr className="border-b border-line text-left text-xs text-muted"><th className="py-1.5 font-medium">任务</th><th className="py-1.5 font-medium">次数</th><th className="py-1.5 font-medium">token</th><th className="py-1.5 font-medium">缓存</th></tr></thead>
              <tbody>
                {tasks.map((task) => {
                  const rows = entries.filter((e) => e.task === task);
                  const tokens = rows.reduce((a, e) => a + e.promptTokens + e.completionTokens, 0);
                  const hits = rows.filter((e) => e.cacheHit).length;
                  return <tr key={task} className="border-b border-line/60"><td className="py-1.5 font-medium text-ink">{task}</td><td className="py-1.5 tabular-nums text-ink-soft">{rows.length}</td><td className="py-1.5 tabular-nums text-ink-soft">{fmt(tokens)}</td><td className="py-1.5 tabular-nums text-ink-soft">{hits}</td></tr>;
                })}
              </tbody>
            </table>
          ) : <p className="text-sm text-muted">尚无调用。浏览节点 / 测量会产生调用并记账。</p>}
          <div className="mt-4 flex flex-wrap items-start justify-between gap-3 border-t border-line pt-3">
            <p className="min-w-0 flex-1 text-xs leading-5 text-muted">
              生成缓存 <span className="font-semibold tabular-nums text-ink-soft">{cacheCount}</span> 条。{cacheHint}
            </p>
            <Button size="sm" variant="ghost" icon={<Icon name="trash" size={14} />} onClick={clearCache}>清空生成缓存</Button>
            <div className="basis-full flex flex-wrap items-center gap-2">
              <Button size="sm" variant="secondary" loading={generatedState.busy} icon={<Icon name="download" size={14} />} onClick={() => void exportGenerated('default')}>导出生成内容</Button>
              <Button size="sm" variant="ghost" icon={<Icon name="external" size={14} />} onClick={() => void exportGenerated('as')}>另存到其他位置…</Button>
            </div>
            {generatedState.message !== null ? <p className="basis-full text-xs text-success">{generatedState.message}</p> : null}
            {cacheNote !== null ? <p className="basis-full text-xs text-success">{cacheNote}</p> : null}
          </div>
        </Card>
      </div>

      {/* 导入确认 */}
      {importState.bundle !== null ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="导入确认">
          <div className="anim-fade absolute inset-0 bg-ink/25" onClick={() => { setMergeReview(null); setImportState((prev) => ({ ...prev, bundle: null })); }} />
          <Card className="anim-pop relative z-10 w-full max-w-md shadow-pop">
            {mergeReview !== null ? (
              <>
                <h3 className="mb-2 flex items-center gap-2 text-base font-semibold"><Icon name="alert" size={17} />合并冲突确认</h3>
                <p className="mb-3 text-sm text-ink-soft">以下 {mergeReview.conflicts.length} 项状态在本地与导入文件中证据同级、时刻相同但结论不同（H13）。逐项选择保留哪边，默认导入值：</p>
                <div className="max-h-64 space-y-2 overflow-auto pr-1">
                  {mergeReview.conflicts.map((c) => {
                    const key = c.nodeId + '|' + c.field;
                    const choice = mergeReview.resolutions[key] ?? 'incoming';
                    const label = nodes[c.nodeId]?.label ?? c.nodeId;
                    const pick = (v: 'local' | 'incoming') => setMergeReview((prev) => prev === null ? prev : { ...prev, resolutions: { ...prev.resolutions, [key]: v } });
                    return (
                      <div key={key} className="rounded-md border border-line p-2">
                        <div className="mb-1.5 text-sm font-medium">{label} · {c.field === 'mastery' ? '掌握度' : '置信度'}</div>
                        <div className="flex gap-2">
                          <button type="button" onClick={() => pick('local')} aria-pressed={choice === 'local'} className={'flex-1 rounded border px-2 py-1 text-xs ' + (choice === 'local' ? 'border-accent bg-accent/10 text-accent' : 'border-line text-ink-soft')}>本地：{String(c.local)}</button>
                          <button type="button" onClick={() => pick('incoming')} aria-pressed={choice === 'incoming'} className={'flex-1 rounded border px-2 py-1 text-xs ' + (choice === 'incoming' ? 'border-accent bg-accent/10 text-accent' : 'border-line text-ink-soft')}>导入：{String(c.incoming)}</button>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="mt-4 flex flex-wrap justify-end gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setMergeReview(null)}>返回</Button>
                  <Button variant="primary" size="sm" loading={importState.busy} onClick={() => void confirmMerge()}>确认合并</Button>
                </div>
              </>
            ) : (
              <>
                <h3 className="mb-2 flex items-center gap-2 text-base font-semibold"><Icon name="upload" size={17} />导入确认</h3>
                <p className="mb-3 text-sm text-ink-soft">文件 {importState.fileName}：校验通过（schema / 版本 / checksum）。</p>
                <ul className="space-y-1 text-sm text-ink-soft">
                  {(() => {
                    const fileCounts = countOf(importState.bundle);
                    return (
                      <>
                        <li>节点 {fileCounts.nodes} · 边 {fileCounts.edges} · 状态 {fileCounts.states}</li>
                        <li>批次 {fileCounts.batches} · 测量 {fileCounts.quizSessions} · 自述 {fileCounts.selfReports} · 书签 {fileCounts.bookmarks}</li>
                        <li className="flex items-center gap-1.5 text-success"><Icon name="check" size={14} />不改你的设置（模型、主题、参数都保持本机现状）</li>
                        <li className="flex items-center gap-1.5 text-success"><Icon name="check" size={14} />不含 apiKey（本机密钥不会被覆盖）</li>
                      </>
                    );
                  })()}
                </ul>
                <div className="mt-4 flex flex-wrap justify-end gap-2">
                  <Button variant="ghost" size="sm" onClick={() => { setMergeReview(null); setImportState((prev) => ({ ...prev, bundle: null })); }}>取消</Button>
                  <Button variant="secondary" size="sm" loading={importState.busy} onClick={() => void startMerge()}>合并导入</Button>
                  <Button variant="primary" size="sm" loading={importState.busy} onClick={() => void applyOverwriteImport()}>覆盖导入</Button>
                </div>
              </>
            )}
          </Card>
        </div>
      ) : null}

      {/* 清空双确认 */}
      {clearStep > 0 ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="清空确认">
          <div className="anim-fade absolute inset-0 bg-ink/25" onClick={() => setClearStep(0)} />
          <Card className="anim-pop relative z-10 w-full max-w-sm shadow-pop">
            <h3 className="mb-2 flex items-center gap-2 text-base font-semibold text-danger"><Icon name="alert" size={17} />{clearStep === 1 ? '清空工作副本？' : '再次确认清空'}</h3>
            <p className="text-sm text-ink-soft">
              {clearStep === 1 ? '将删除所有节点、边、状态、候选批与测量记录（设置与备份保留）。此操作不可撤销。' : '这是第二次确认。点击「确认清空」后立即执行，无法恢复。'}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setClearStep(0)}>取消</Button>
              {clearStep === 1 ? (
                <Button variant="danger" size="sm" onClick={() => setClearStep(2)}>继续</Button>
              ) : (
                <Button variant="danger" size="sm" onClick={() => void clearNow()}>确认清空</Button>
              )}
            </div>
          </Card>
        </div>
      ) : null}

      {/* 恢复覆盖前备份（审计 MINOR-15） */}
      {backupState.open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="恢复覆盖前备份">
          <div className="anim-fade absolute inset-0 bg-ink/25" onClick={() => setBackupState((s) => ({ ...s, open: false }))} />
          <Card className="anim-pop relative z-10 w-full max-w-md shadow-pop">
            <h3 className="mb-2 flex items-center gap-2 text-base font-semibold"><Icon name="refresh" size={17} />恢复覆盖前备份</h3>
            <p className="mb-3 text-sm text-ink-soft">覆盖导入 / 恢复前会自动备份工作副本，保留最近 3 份。选一份恢复；恢复前的当前状态也会再备份，可继续撤销。</p>
            {backupState.message ? <p className="mb-3 rounded-md bg-sunken px-3 py-2 text-xs leading-5 text-ink-soft">{backupState.message}</p> : null}
            {backupState.rows.length > 0 ? (
              <ul className="mb-4 max-h-64 space-y-2 overflow-auto pr-1">
                {backupState.rows.map((row) => (
                  <li key={row.id} className="flex items-center justify-between gap-3 rounded-md border border-line px-3 py-2">
                    <div className="text-xs leading-5">
                      <p className="font-medium text-ink">{new Date(row.at).toLocaleString()}</p>
                      <p className="text-muted">{row.bundle.nodes.length} 节点 · {row.bundle.edges.length} 边</p>
                    </div>
                    <Button variant="secondary" size="sm" loading={backupState.busy} onClick={() => void doRestore(row.id)}>恢复</Button>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="flex justify-end">
              <Button variant="ghost" size="sm" onClick={() => setBackupState((s) => ({ ...s, open: false }))}>关闭</Button>
            </div>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
