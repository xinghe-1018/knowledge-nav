/**
 * 上次布局缓存（M11.2 / OUTLINE-M11 §3 D3）。
 *
 * 为什么需要：布局挪进 Worker 后，首帧仍然要等一次回包（2000 节点 elk 要 1.4s，
 * 即便是页面的力导向也要几十 ms）。缓存命中时先把上次的树 + 布局直接画出来，
 * 回包到了再替换 —— 用户看到的是「瞬间出图 → 数字微调」，而不是白屏转圈。
 *
 * 两层：内存 LRU（8 条）+ sessionStorage（关标签页即失效，不落 Dexie、不进导出）。
 * 指纹覆盖所有进布局的输入（nodes/edges/states/batches/filter/subjectId/sortMode），
 * 任何一个变了就不命中，宁可重算也不画旧图。
 */
import type { KnowledgeTree } from '@/services/knowledgeTree';
import type { LayoutState } from '@/services/treeFlow';
import { edgeEntriesOf } from './types';
import type { TreeLayoutInput, TreeLayoutOptions } from './types';

export interface CachedTreeLayout {
  tree: KnowledgeTree;
  layout: LayoutState;
}

/** 内存里最多留几张（用户来回切筛选/学科时最有用）。 */
const MEMORY_LIMIT = 8;
/** sessionStorage 单条上限：超过就只留内存（沙箱 5MB，塞爆会让写操作抛异常）。 */
const SESSION_MAX_CHARS = 1_500_000;
const SESSION_PREFIX = 'kn.treeLayout.';

const memory = new Map<string, CachedTreeLayout>();

function hashText(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * 布局输入指纹：把真正影响布局/节点的字段拼成一条稳定字符串再哈希。
 * 不直接 stringify 整个 store：states 里的证据链/时间戳与布局无关，带上只会白算。
 */
export function fingerprintTreeLayout(input: TreeLayoutInput, options: TreeLayoutOptions): string {
  const parts: string[] = [];
  parts.push('s:' + options.sortMode);
  parts.push('e:' + (options.engine ?? 'flow'));
  parts.push('f:' + input.filter);
  parts.push('sub:' + (input.subjectId ?? ''));
  const nodeIds = Object.keys(input.nodes).sort();
  for (const id of nodeIds) {
    const node = input.nodes[id];
    if (node === undefined) continue;
    parts.push([
      id, node.canonicalKey, node.label, node.kind, node.granularity,
      node.parentIds.join('>'), node.aliases.join('~'),
      node.difficulty ?? ''].join('|'));
  }
  for (const [id, edge] of edgeEntriesOf(input.edges)) {
    parts.push('e ' + id + '|' + edge.from + '>' + edge.to + '|' + edge.type);
  }
  for (const id of Object.keys(input.states).sort()) {
    const state = input.states[id];
    if (state === undefined) continue;
    parts.push('st ' + id + '|' + state.mastery + '|' + state.exposure);
  }
  const batches = input.batches ?? {};
  for (const id of Object.keys(batches).sort()) {
    const batch = batches[id];
    if (batch === undefined) continue;
    parts.push('b ' + id + '|' + batch.items.map((item) => item.label + '~' + item.canonicalKey + '~' + item.relation + '~' + item.difficulty).join(','));
  }
  return hashText(parts.join('\n'));
}

function store(): Storage | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    return sessionStorage;
  } catch {
    // 隐私模式 / 跨源隔离都可能让访问直接抛。
    return null;
  }
}

/** 读缓存：内存优先，没有再试 sessionStorage（读了会回填内存）。 */
export function readLayoutCache(fingerprint: string): CachedTreeLayout | null {
  const hit = memory.get(fingerprint);
  if (hit !== undefined) {
    // LRU：命中即挪到队尾。
    memory.delete(fingerprint);
    memory.set(fingerprint, hit);
    return hit;
  }
  const storage = store();
  if (storage === null) return null;
  try {
    const raw = storage.getItem(SESSION_PREFIX + fingerprint);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as CachedTreeLayout;
    if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.tree?.nodes) || !Array.isArray(parsed.layout?.nodes)) return null;
    memory.set(fingerprint, parsed);
    return parsed;
  } catch {
    return null;
  }
}

/** 写缓存：内存必写，sessionStorage 尽力而为（超限/不可用就算了）。 */
export function writeLayoutCache(fingerprint: string, value: CachedTreeLayout): void {
  memory.set(fingerprint, value);
  while (memory.size > MEMORY_LIMIT) {
    const oldest = memory.keys().next();
    if (oldest.done === true) break;
    memory.delete(oldest.value);
  }
  const storage = store();
  if (storage === null) return;
  try {
    const raw = JSON.stringify(value);
    if (raw.length > SESSION_MAX_CHARS) return;
    storage.setItem(SESSION_PREFIX + fingerprint, raw);
  } catch {
    // 配额满 / 禁用：静默降级到只剩内存缓存。
  }
}

/** 单测/排障用。 */
export function clearLayoutCache(): void {
  memory.clear();
  const storage = store();
  if (storage === null) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key !== null && key.startsWith(SESSION_PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    // 忽略
  }
}