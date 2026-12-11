/**
 * 点关键词 → 真正「学这个关键词」（OUTLINE-NEXT §M7.1）。
 *
 * 修的是这个 bug：正文里的 [[kw:...]] 胶囊在没有 onKwClick 的页面（术语页、未知节点页）
 * 只做 navigate('/node/' + key)，那个节点并不存在，于是落进「没有找到这个节点」死胡同。
 * 现在统一走这里：复用/新建概念节点 → 连父边 → 打开内容；导航（改 URL）交调用方，
 * 因为本文件不认识 React Router。
 */
import { resolveConceptNodeWithAliases, type IdentityVia } from './identity';
import { linkChildToParent } from './hierarchy';
import { openNodeContent } from './viewNavigator';
import type { LlmGateway } from './llm';

export interface OpenKeywordInput {
  /** 标记里的键（canonicalKey 形态）。 */
  key: string;
  /** 显示文本（人读 label）；缺省用 key。 */
  displayText?: string;
  /** 从哪个节点点进来的：连 parent 边 + 追加父路径。 */
  parentNodeId?: string;
  /** 新节点的粒度，默认 2（关键词层；与 TermPage 下钻一致）。 */
  granularity?: number;
  /** 以下仅供测试注入：生产代码走默认网关与默认超时。 */
  gateway?: LlmGateway;
  allowT9?: boolean;
  timeoutMs?: number;
  now?: () => number;
}

export interface OpenKeywordResult {
  nodeId: string;
  created: boolean;
  /** 复用时靠哪一层命中（'new' 表示新建）。 */
  reusedVia: IdentityVia;
}

/**
 * 打开/创建关键词节点并压一次内容站；调用方随后 navigate('/node/' + nodeId)。
 * 失败会抛错（label 空、存储异常），UI 侧负责显示提示。
 */
export async function openKeyword(input: OpenKeywordInput): Promise<OpenKeywordResult> {
  const label = input.displayText?.trim() || input.key.trim();
  if (label.length === 0) throw new Error('关键词不能为空');

  const resolved = await resolveConceptNodeWithAliases({
    label,
    granularity: input.granularity ?? 2,
    ...(input.parentNodeId === undefined ? {} : { parentNodeId: input.parentNodeId }),
    ...(input.allowT9 === undefined ? {} : { allowT9: input.allowT9 }),
    ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
    ...(input.gateway === undefined ? {} : { gateway: input.gateway }),
    ...(input.now === undefined ? {} : { now: input.now }),
  });

  if (input.parentNodeId !== undefined) linkChildToParent(input.parentNodeId, resolved.nodeId);
  openNodeContent(resolved.nodeId);
  return { nodeId: resolved.nodeId, created: resolved.created, reusedVia: resolved.via };
}
