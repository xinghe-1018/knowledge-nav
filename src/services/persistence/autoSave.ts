/**
 * 自动保存 / 启动恢复（OUTLINE §10，M4）。
 *
 * - 订阅 cognitionStore / viewStore / settingsStore，变更后 write-through 写工作副本（默认 0ms，同 tick 合并）；
 *   原 2s debounce 在「突变后立刻整页导航/关标签」时会丢数据：pagehide 的异步 Dexie 写常来不及 commit。
 * - 一次写入 = 一个 Dexie 事务里的全量替换（db.ts writeWorkspace），避免半写；
 * - restoreWorkspace 读库后恢复三个 store；settings 缺失时不动（由 settingsStore 的默认值兜底）。
 * - 设置另有一份 **localStorage 同步镜像**（不含 apiKey）：IndexedDB 事务是异步的，
 *   「改设置后立刻整页导航」时连 write-through 都可能来不及 commit；同步镜像保证主题/参数不丢，
 *   恢复时仅当镜像比库里的 lastSavedAt 新才采用（即库写确实丢了的那次变更）。
 *
 * 设计取舍：工作副本是「崩溃安全」而不是数据层（H11），所以这里不做增量 diff，
 * 也不做冲突解决——冲突只发生在显式导入（mergeEngine）。
 */
import { cognitionSnapshot, useCognitionStore } from '@/stores/cognitionStore';
import { useAssistantStore, toAssistantRecords } from '@/stores/assistantStore';
import { useBookmarkStore } from '@/stores/bookmarkStore';
import { getSettings, useSettingsStore } from '@/stores/settingsStore';
import { useViewStore } from '@/stores/viewStore';
import { normalizeViewEntry } from '@/services/viewNavigator';
import type { Settings, ViewStackEntry } from '@/types';
import { zBookmark, zSettings } from '@/types/schemas';
import { db as defaultDb, readWorkspace, writeWorkspace, type KnowledgeNavDb, type WorkspaceSnapshot } from './db';

export interface AutoSaveOptions {
  /** 变更后延迟写入的毫秒数，默认 0 = write-through（同 tick 合并；§10 崩溃安全）。 */
  debounceMs?: number;
  /** 指定数据库实例（测试注入用），默认全局 db。 */
  db?: KnowledgeNavDb;
}

/** 待触发的 debounce 计时器（模块级：同一页面只允许一个自动保存实例）。 */
interface PendingSave {
  timer: ReturnType<typeof setTimeout>;
  db: KnowledgeNavDb;
}

/** 设置同步镜像键（localStorage，同步写；不含 apiKey）。 */
const SETTINGS_MIRROR_KEY = 'knowledge-nav.settings.mirror';

interface SettingsMirror {
  savedAt: number;
  settings: Partial<Settings>;
}

/** 同步落一份设置镜像；失败（隐私模式/配额）静默忽略，Dexie 仍是主存储。 */
function writeSettingsMirror(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const { apiKey: _apiKey, ...rest } = zSettings.parse(getSettings());
    void _apiKey;
    const mirror: SettingsMirror = { savedAt: Date.now(), settings: rest };
    localStorage.setItem(SETTINGS_MIRROR_KEY, JSON.stringify(mirror));
  } catch {
    // 镜像只是崩溃安全兜底，写不进不影响主流程。
  }
}

function readSettingsMirror(): SettingsMirror | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    const raw = localStorage.getItem(SETTINGS_MIRROR_KEY);
    if (!raw) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const { savedAt, settings } = parsed as { savedAt?: unknown; settings?: unknown };
    if (typeof savedAt !== 'number' || typeof settings !== 'object' || settings === null) return undefined;
    const checked = zSettings.partial().safeParse(settings);
    if (!checked.success) return undefined;
    return { savedAt, settings: checked.data };
  } catch {
    return undefined;
  }
}

let pending: PendingSave | undefined;
/** 串行化写入，避免两次全量写并发交错。 */
let writeQueue: Promise<void> = Promise.resolve();

async function persistWorkspace(target: KnowledgeNavDb): Promise<void> {
  // getSettings() 是「设置字段 + action 函数」的混合状态；zSettings.parse 只保留声明字段，否则 IndexedDB 克隆失败。
  const settings = zSettings.parse(getSettings());
  await writeWorkspace(
    target,
    cognitionSnapshot(),
    settings,
    useViewStore.getState().stack,
    useBookmarkStore.getState().bookmarks,
    // 随身问答历史（M9）：流式中间态在 store 里就被 toAssistantRecords 滤掉，库里只会出现 done/error
    toAssistantRecords(useAssistantStore.getState().messages),
  );
}

/** 把一次全量写排进队列；返回本次写入的 Promise（失败可见，队列本身不中断）。 */
function enqueueWrite(target: KnowledgeNavDb): Promise<void> {
  const next = writeQueue.then(() => persistWorkspace(target));
  writeQueue = next.catch((error: unknown) => {
    // 自动保存失败不能拖死后续保存；错误记录后队列继续。
    console.error('[autoSave] 工作副本写入失败：', error);
  });
  return next;
}

/** 清掉尚未触发的 debounce 计时器。 */
function cancelPending(): void {
  if (pending === undefined) return;
  clearTimeout(pending.timer);
  pending = undefined;
}

/**
 * 启动自动保存；返回 stop 函数（取消订阅 + 清掉未触发的计时器）。
 * 注意：stop 不 flush，需要落盘时先调用 flushWorkspaceNow()。
 */
export function startAutoSave(options: AutoSaveOptions = {}): () => void {
  const target = options.db ?? defaultDb;
  // 0 = write-through：每次变更尽快落盘（串行队列合并同 tick 突发），把「离页丢数据」窗口压到一次事务提交。
  const debounceMs = options.debounceMs ?? 0;
  let stopped = false;

  const schedule = (): void => {
    if (stopped) return;
    cancelPending();
    if (debounceMs <= 0) {
      // write-through：不经过 setTimeout（macrotask 会在整页导航 teardown 时被杀），
      // 变更当 tick 就排进串行写队列，把离页丢数据窗口压到一次事务提交。
      enqueueWrite(target).catch((error: unknown) => {
        console.error('[autoSave] 即时保存失败：', error);
      });
      return;
    }
    pending = {
      db: target,
      timer: setTimeout(() => {
        pending = undefined;
        enqueueWrite(target).catch((error: unknown) => {
          console.error('[autoSave] 定时保存失败：', error);
        });
      }, debounceMs),
    };
  };

  const unsubscribers = [
    useCognitionStore.subscribe(schedule),
    useViewStore.subscribe(schedule),
    useBookmarkStore.subscribe(schedule),
    useSettingsStore.subscribe(() => {
      writeSettingsMirror();
      schedule();
    }),
    useAssistantStore.subscribe((state, previous) => {
      // 流式期间不写库（§4.6）：delta 只改内存，等 busy 落回 false 的那次变更再整体写一次。
      if (state.messages === previous.messages) return;
      if (state.busy) return;
      schedule();
    }),
  ];

  return () => {
    stopped = true;
    for (const unsubscribe of unsubscribers) unsubscribe();
    cancelPending();
  };
}

/** 立即把当前内存状态写入工作副本（取消防抖等待，并等待队列里的写入完成）。 */
export async function flushWorkspaceNow(options: AutoSaveOptions = {}): Promise<void> {
  const target = options.db ?? pending?.db ?? defaultDb;
  cancelPending();
  await enqueueWrite(target);
}

function hasWorkspaceContent(workspace: WorkspaceSnapshot): boolean {
  const { snapshot, viewStack } = workspace;
  return (
    Object.keys(snapshot.nodes).length > 0 ||
    snapshot.edges.length > 0 ||
    Object.keys(snapshot.states).length > 0 ||
    Object.keys(snapshot.batches).length > 0 ||
    Object.keys(snapshot.quizSessions).length > 0 ||
    snapshot.selfReports.length > 0 ||
    viewStack.length > 0 ||
    workspace.bookmarks.length > 0 ||
    workspace.assistantMessages.length > 0
  );
}

/**
 * 启动恢复（含视图栈现场，§10）。
 * 库为空时是空操作（不把内存里已有的状态清空）；settings 有值才更新。
 * restored 表示「确实恢复了学习数据」，仅恢复过设置时为 false。
 */
export async function restoreWorkspace(
  options: AutoSaveOptions = {},
): Promise<{ restored: boolean; viewStackLength: number }> {
  const target = options.db ?? defaultDb;
  const workspace = await readWorkspace(target);
  const restored = hasWorkspaceContent(workspace);

  if (restored) {
    useCognitionStore.getState().hydrate(workspace.snapshot);
    // 旧版本/手工导入的栈项可能带着已不认识的 type：先按内容归一化，再进内存（m07333）
    const stack = workspace.viewStack
      .map((entry) => normalizeViewEntry(entry))
      .filter((entry): entry is ViewStackEntry => entry !== null);
    useViewStore.getState().hydrateStack(stack);
    // 书签（m09891）：坏行直接丢掉，不让一条脏数据把整个启动恢复拖失败
    const bookmarks = workspace.bookmarks
      .map((row) => zBookmark.safeParse(row))
      .filter((result) => result.success)
      .map((result) => result.data);
    useBookmarkStore.getState().hydrate(bookmarks);
    // 问答历史（M9）：hydrate 内部逐条 safeParse，坏行丢掉，不让一条脏数据毁掉启动恢复
    useAssistantStore.getState().hydrate(workspace.assistantMessages);
  }
  if (workspace.settings !== undefined) {
    useSettingsStore.getState().update(workspace.settings);
  }
  // 同步镜像比库新 ⇒ 库里那次设置写丢了（快速离页），用镜像补回（不含 apiKey，不动已恢复的 key）。
  const mirror = readSettingsMirror();
  if (mirror !== undefined && mirror.savedAt > (workspace.lastSavedAt ?? 0)) {
    useSettingsStore.getState().update(mirror.settings);
  }

  return { restored, viewStackLength: workspace.viewStack.length };
}
