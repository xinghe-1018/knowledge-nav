/**
 * 工作副本持久化（OUTLINE §10，M4）。
 *
 * H11 口径：这里只是**插件内工作副本**（崩溃安全、本机 IndexedDB），
 * 不等于数据层——数据层是用户显式导出的文件（见 exportImport.ts）。
 *
 * 表结构按 §10：nodes/edges/states/batches/quizSessions/selfReports/viewStack/settings/meta/backups。
 * 写入策略（autoSave.ts）：单用户本地数据量小，每次在一个 Dexie 事务里 clear + bulkPut 全量，
 * 避免「写了一半」的中间态。读取时空表返回空集合，settings 缺失返回 undefined，由调用方合并默认值。
 */
import Dexie, { type Table } from 'dexie';
import type {
  Bookmark,
  CandidateBatch,
  ConceptNode,
  Edge,
  ExportBundle,
  QuizSession,
  SelfReport,
  Settings,
  UserNodeState,
  ViewStackEntry,
} from '@/types';
import type { AssistantMessageRecord } from '@/types/schemas';

/** 数据库名（§10）。 */
export const DB_NAME = 'knowledge-nav';

/** settings 表只有一行，键固定（schema 只索引 key，字段随 Settings 演进）。 */
export const SETTINGS_KEY = 'workspace-settings';
/** meta 表的「上次保存时间」键。 */
export const LAST_SAVED_AT_KEY = 'lastSavedAt';
/** 覆盖导入前自动备份的保留份数（§6.5：保留最近 3 份）。 */
export const BACKUP_RETAIN_COUNT = 3;

/**
 * 自增主键表在存储行上会多出 seq 字段（edges/selfReports/viewStack）。
 * 读库时剥掉，保证内存/导出数据永远是 §5 的纯对象形状。
 */
export type PersistedEdge = Edge & { seq?: number };
export type PersistedSelfReport = SelfReport & { seq?: number };
export type PersistedViewStackEntry = ViewStackEntry & { seq?: number };

export interface SettingsRow {
  key: string;
  value: Settings;
}

export interface MetaRow {
  key: string;
  value: unknown;
}

/** 覆盖导入前的工作副本快照（保留最近 3 份，§6.5）。 */
export interface BackupRow {
  id: string;
  /** 单调递增的备份时间（同一毫秒内连续备份也能稳定排序）。 */
  at: number;
  bundle: ExportBundle;
}

/** LLM 输出持久缓存行（M4：刷新后免重烧 token，审计 MAJOR-2）。 */
export interface LlmCacheRow {
  key: string;
  value: unknown;
  createdAt: number;
}

/** cognitionStore 的内存快照形状（与 §5 对应）。 */
export interface CognitionSnapshot {
  nodes: Record<string, ConceptNode>;
  edges: Edge[];
  states: Record<string, UserNodeState>;
  batches: Record<string, CandidateBatch>;
  quizSessions: Record<string, QuizSession>;
  selfReports: SelfReport[];
}

/** 读库返回的工作副本；表为空时 snapshot 为空集合、settings 为 undefined。 */
export interface WorkspaceSnapshot {
  snapshot: CognitionSnapshot;
  viewStack: ViewStackEntry[];
  /** 想学书签（m09891）；旧库没有这张表时为空数组。 */
  bookmarks: Bookmark[];
  /** 随身问答历史（M9）；旧库没有这张表时为空数组。 */
  assistantMessages: AssistantMessageRecord[];
  settings: Settings | undefined;
  lastSavedAt: number | undefined;
}

export class KnowledgeNavDb extends Dexie {
  nodes!: Table<ConceptNode, string>;
  edges!: Table<PersistedEdge, number>;
  states!: Table<UserNodeState, string>;
  batches!: Table<CandidateBatch, string>;
  quizSessions!: Table<QuizSession, string>;
  selfReports!: Table<PersistedSelfReport, number>;
  viewStack!: Table<PersistedViewStackEntry, number>;
  bookmarks!: Table<Bookmark, string>;
  assistantMessages!: Table<AssistantMessageRecord, string>;
  settings!: Table<SettingsRow, string>;
  meta!: Table<MetaRow, string>;
  backups!: Table<BackupRow, string>;
  llmCache!: Table<LlmCacheRow, string>;

  constructor(name: string = DB_NAME) {
    super(name);
    // version(1)：M4 首个持久化版本；schemaVersion 迁移链预留（§10）。
    this.version(1).stores({
      nodes: 'id, canonicalKey, label, kind',
      edges: '++seq, from, to, type',
      states: 'nodeId',
      batches: 'id, parentNodeId',
      quizSessions: 'id, directionNodeId, status',
      // Dexie 索引本身即为稀疏（缺值不建条），不写 '?' 可选标记；'?' 不是合法 schema 语法，会触发 VersionError。
      selfReports: '++seq, createdAt',
      viewStack: '++seq',
      settings: 'key',
      meta: 'key',
      backups: 'id, at',
    });
    // version(2)：新增 LLM 输出持久缓存表（审计 MAJOR-2，刷新后 T6/T7/T8 免重烧）。
    this.version(2).stores({ llmCache: 'key' });
    // version(3)：想学书签（m09891）。单独一张表而不是塞进 nodes/states：
    // 书签是用户意图，不是认知记录；候选书签还没有节点（H4 懒生成），主键只能是自己的 id。
    this.version(3).stores({ bookmarks: 'id, canonicalKey, status, createdAt' });
    // version(4)：随身问答历史（M9）。单独一张表：问答是会话记录，不是认知数据，
    // 200 条上限与「流式期间不写库」的写入策略都在 store/autoSave 层控制。
    this.version(4).stores({ assistantMessages: 'id, nodeId, at' });
  }
}

/** 全局唯一数据库实例（浏览器/测试共用；测试用 fake-indexeddb 注入实现）。 */
export const db = new KnowledgeNavDb();

/** 去掉自增主键 seq，恢复 §5 的纯对象形状。 */
function withoutSeq<T extends { seq?: number }>(row: T): Omit<T, 'seq'> {
  const { seq, ...rest } = row;
  void seq;
  return rest;
}

/** 从指定 Database 读取工作副本（loadWorkspace 与测试共用）。 */
export async function readWorkspace(source: KnowledgeNavDb): Promise<WorkspaceSnapshot> {
  return source.transaction(
    'r',
    [
      source.nodes,
      source.edges,
      source.states,
      source.batches,
      source.quizSessions,
      source.selfReports,
      source.viewStack,
      source.bookmarks,
      source.assistantMessages,
      source.settings,
      source.meta,
    ],
    async () => {
      const [
        nodeRows,
        edgeRows,
        stateRows,
        batchRows,
        sessionRows,
        reportRows,
        viewRows,
        bookmarkRows,
        assistantRows,
        settingRow,
        metaRow,
      ] =
        await Promise.all([
          source.nodes.toArray(),
          source.edges.toArray(),
          source.states.toArray(),
          source.batches.toArray(),
          source.quizSessions.toArray(),
          source.selfReports.toArray(),
          source.viewStack.toArray(),
          source.bookmarks.toArray(),
          source.assistantMessages.toArray(),
          source.settings.get(SETTINGS_KEY),
          source.meta.get(LAST_SAVED_AT_KEY),
        ]);

      const snapshot: CognitionSnapshot = {
        nodes: Object.fromEntries(nodeRows.map((node) => [node.id, node])),
        edges: edgeRows.map(withoutSeq),
        states: Object.fromEntries(stateRows.map((state) => [state.nodeId, state])),
        batches: Object.fromEntries(batchRows.map((batch) => [batch.id, batch])),
        quizSessions: Object.fromEntries(sessionRows.map((session) => [session.id, session])),
        selfReports: reportRows.map(withoutSeq),
      };

      return {
        snapshot,
        viewStack: viewRows.map(withoutSeq),
        bookmarks: bookmarkRows,
        // 问答历史按时间排序返回：表主键是 id，toArray() 的顺序没有语义，
        // 而恢复/导出都按 at 理解先后（同 at 再按 id 稳定）。
        assistantMessages: assistantRows.sort(
          (left, right) => left.at - right.at || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
        ),
        settings: settingRow?.value,
        lastSavedAt: typeof metaRow?.value === 'number' ? metaRow.value : undefined,
      };
    },
  );
}

/** 读全局工作副本（表为空时返回空集合 + settings undefined）。 */
export async function loadWorkspace(): Promise<WorkspaceSnapshot> {
  return readWorkspace(db);
}

/** 全量写入工作副本：单事务 clear + 批量写，杜绝半写状态。 */
export async function writeWorkspace(
  source: KnowledgeNavDb,
  snapshot: CognitionSnapshot,
  settings: Settings,
  viewStack: ViewStackEntry[],
  bookmarks: Bookmark[] = [],
  assistantMessages: AssistantMessageRecord[] = [],
): Promise<void> {
  const savedAt = Date.now();
  const nodes = Object.values(snapshot.nodes);
  const states = Object.values(snapshot.states);
  const batches = Object.values(snapshot.batches);
  const sessions = Object.values(snapshot.quizSessions);

  await source.transaction(
    'rw',
    [
      source.nodes,
      source.edges,
      source.states,
      source.batches,
      source.quizSessions,
      source.selfReports,
      source.viewStack,
      source.bookmarks,
      source.assistantMessages,
      source.settings,
      source.meta,
    ],
    async () => {
      await Promise.all([
        source.nodes.clear(),
        source.edges.clear(),
        source.states.clear(),
        source.batches.clear(),
        source.quizSessions.clear(),
        source.selfReports.clear(),
        source.viewStack.clear(),
        source.bookmarks.clear(),
        source.assistantMessages.clear(),
      ]);

      if (nodes.length > 0) await source.nodes.bulkPut(nodes);
      if (snapshot.edges.length > 0) await source.edges.bulkAdd(snapshot.edges);
      if (states.length > 0) await source.states.bulkPut(states);
      if (batches.length > 0) await source.batches.bulkPut(batches);
      if (sessions.length > 0) await source.quizSessions.bulkPut(sessions);
      if (snapshot.selfReports.length > 0) await source.selfReports.bulkAdd(snapshot.selfReports);
      if (viewStack.length > 0) await source.viewStack.bulkAdd(viewStack);
      if (bookmarks.length > 0) await source.bookmarks.bulkPut(bookmarks);
      if (assistantMessages.length > 0) await source.assistantMessages.bulkPut(assistantMessages);

      await source.settings.put({ key: SETTINGS_KEY, value: settings });
      await source.meta.put({ key: LAST_SAVED_AT_KEY, value: savedAt });
    },
  );
}

/**
 * 只替换视图栈（滚动位置 / 压栈 / 回退）。学习数据没有变化，不能为了一个 scrollTop
 * 去清空并重写 nodes、states、quiz 等全部表。仍在单独事务里 clear+bulkAdd，保证栈本身不半写。
 * 不更新 lastSavedAt：设置镜像拿它比较的是「完整快照」的落盘时间。
 */
export async function writeViewStack(source: KnowledgeNavDb, viewStack: ViewStackEntry[]): Promise<void> {
  await source.transaction('rw', source.viewStack, async () => {
    await source.viewStack.clear();
    if (viewStack.length > 0) await source.viewStack.bulkAdd(viewStack);
  });
}

/**
 * 清空「工作副本」学习数据（导入前/重置用）。
 * 刻意保留 settings（本机配置与 apiKey，§10 隐私口径）与 backups（覆盖导入的后悔药）。
 * 注意：不清内存 store，调用方需要自己 resetCognition / resetStack（本层不碰 UI 状态）。
 */
export async function clearWorkspace(): Promise<void> {
  await clearWorkspaceIn(db);
}

export async function clearWorkspaceIn(source: KnowledgeNavDb): Promise<void> {
  await source.transaction(
    'rw',
    [
      source.nodes,
      source.edges,
      source.states,
      source.batches,
      source.quizSessions,
      source.selfReports,
      source.viewStack,
      source.bookmarks,
      source.assistantMessages,
      source.meta,
    ],
    async () => {
      await Promise.all([
        source.nodes.clear(),
        source.edges.clear(),
        source.states.clear(),
        source.batches.clear(),
        source.quizSessions.clear(),
        source.selfReports.clear(),
        source.viewStack.clear(),
        source.bookmarks.clear(),
        source.assistantMessages.clear(),
        source.meta.clear(),
      ]);
    },
  );
}
