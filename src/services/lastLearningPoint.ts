import type { ConceptNode, UserNodeState } from '@/types';

/** 「上次学习点」的展示口径：只带界面需要的字段，不外泄整条状态。 */
export interface LastLearningPoint {
  nodeId: string;
  label: string;
  /** 最近一次打开的时间戳（UserNodeState.lastVisitedAt）。 */
  at: number;
}

/**
 * 「上次学习点」= 最近一次打开过的节点（visitCount > 0 且节点仍存在）。
 *
 * 口径只有这一份（m07036）：入口页的「继续上次学习」和知识树的「回到上次学习点」
 * 都调它，避免两处各写一套遍历导致「入口说 A、树说 B」。
 * 同 lastVisitedAt 时按 nodeId 字典序取一个，保证结果确定（同一个工作副本每次算出来一样）。
 */
export function findLastLearningPoint(
  nodes: Record<string, ConceptNode>,
  states: Record<string, UserNodeState>,
): LastLearningPoint | null {
  let best: LastLearningPoint | null = null;
  for (const [nodeId, state] of Object.entries(states)) {
    const node = nodes[nodeId];
    if (node === undefined || state.visitCount <= 0) continue;
    if (best === null || state.lastVisitedAt > best.at || (state.lastVisitedAt === best.at && nodeId < best.nodeId)) {
      best = { nodeId, label: node.label, at: state.lastVisitedAt };
    }
  }
  return best;
}
