/**
 * 谱系层级写入（OUTLINE §6.6 / §12.am）。
 *
 * 知识树只能靠 parentIds 或 type=parent 的边认出「谁在谁下面」。任何「从 A 走到 B」的入口
 * （正文关键词、测量里抽出的概念、自述里提取的概念）都必须显式记下这层关系，
 * 否则这些节点在树里会变成互不相干的孤根 —— 2026-12-08 用户看到「没有一个先后顺序」就是这个。
 *
 * 幂等：parentIds 去重、边由 cognitionStore.addEdge 去重，重复调用不会产生重复关系。
 */
import { mergeParentPaths } from '@/services/dedupe';
import { useCognitionStore } from '@/stores/cognitionStore';
import type { Edge } from '@/types';

/** 把 child 挂到 parent 下面（parentIds + 一条 parent 边）。parent/child 不存在或自环时静默跳过。 */
export function linkChildToParent(parentId: string, childId: string): void {
  if (parentId === childId) return;
  const store = useCognitionStore.getState();
  const parent = store.nodes[parentId];
  const child = store.nodes[childId];
  if (parent === undefined || child === undefined) return;
  const parentIds = mergeParentPaths(child.parentIds, parentId);
  if (parentIds.length !== child.parentIds.length) {
    useCognitionStore.getState().upsertNode({ ...child, parentIds });
  }
  const edge: Edge = { from: parent.id, to: child.id, type: 'parent' } as Edge;
  useCognitionStore.getState().addEdge(edge);
}
