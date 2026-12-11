/**
 * 渲染用的节点/边派生（M11.3）。
 *
 * 为什么单独拿出来：悬停要「0 React commit」，就必须让节点的 props 与悬停完全无关 ——
 * 悬停只走 DOM（treeHoverHighlight.ts），displayNodes 只在筛选/搜索/合并/闪烁变化时重算。
 * 这两条性质（悬停无关 + 未变节点保持引用）在这里用纯函数表达，也就能被单测钉住。
 *
 * 纯计算：不碰 DOM、不碰 React 运行时（@xyflow/react 只 import type，编译后被擦掉）。
 */
import type { Edge, Node } from '@xyflow/react';
import type { ConceptData, LayoutEdge, LayoutState } from './treeFlow';

export interface DisplayNodeOptions {
  /** 层级筛选（点击图例）；空集 = 全显示。 */
  tierFilter: ReadonlySet<string>;
  /** 搜索命中的节点 id（null = 没在搜索）。 */
  hitIds: ReadonlySet<string> | null;
  mergeMode: boolean;
  mergeSource: string | null;
  flashId: string | null;
}

export interface DisplayEdgeOptions {
  /** 当前悬停的节点（只影响边的显隐/加粗，不影响节点）。 */
  hoverId: string | null;
  /** 「全部显示」开关：关着时只有主干线常驻，其余悬停才出现。 */
  showAllLinks: boolean;
}

/**
 * 渲染节点：只按「层级筛选 / 搜索命中 / 合并 / 闪烁」覆写 data。
 * 没有任何变化的节点直接返回原对象（引用不变）→ React.memo 一定 bail out。
 */
export function buildDisplayNodes(layout: LayoutState | null, options: DisplayNodeOptions): Node[] {
  if (layout === null) return [];
  const { tierFilter, hitIds, mergeMode, mergeSource, flashId } = options;
  return layout.nodes.map((node) => {
    if (node.type !== 'concept') {
      // 「未看」虚线节点（pending）与难度带（band）不参与掌握度/层级筛选，也不参与搜索高亮。
      return node as unknown as Node;
    }
    const data = node.data as ConceptData;
    const hidden = tierFilter.size > 0 && !tierFilter.has(data.tier);
    const hit = (hitIds !== null && hitIds.has(node.id)) || (mergeMode && node.id === mergeSource);
    const dim = hitIds !== null && !hit;
    const flash = flashId === node.id;
    if (!hidden && !hit && !dim && !flash) return node as unknown as Node;
    return {
      ...node,
      hidden,
      data: { ...data, hit, flash, dim },
    } as unknown as Node;
  });
}

/**
 * 渲染边：只随「隐藏节点 / 悬停 / 全部显示」变。
 * 悬停时这一簇加到最上面（zIndex 2）并加粗 —— 原来 e2e 用 stroke-width 断言，保持不变。
 */
export function buildDisplayEdges(
  layout: LayoutState | null,
  displayNodes: readonly Node[],
  options: DisplayEdgeOptions,
): Edge[] {
  if (layout === null) return [];
  const { hoverId, showAllLinks } = options;
  const hiddenIds = new Set(displayNodes.filter((node) => node.hidden === true).map((node) => node.id));
  const out: Edge[] = [];
  for (const edge of layout.edges as LayoutEdge[]) {
    if (hiddenIds.has(edge.source) || hiddenIds.has(edge.target)) continue;
    const kind = (edge.data as { kind?: string } | undefined)?.kind ?? 'parent';
    const onHover = hoverId !== null && (edge.source === hoverId || edge.target === hoverId);
    if (kind !== 'parent' && !showAllLinks && !onHover) continue;
    // 开着「全部显示」时也要加粗悬停这一簇：线都在，但得看得出鼠标停的是谁的关系。
    out.push({
      ...edge,
      hidden: false,
      ...(onHover
        ? {
            style: {
              ...edge.style,
              opacity: kind === 'parent' ? 0.95 : 0.85,
              strokeWidth: kind === 'parent' ? 1.8 : 1.3,
            },
            zIndex: 2,
          }
        : {}),
    } as unknown as Edge);
  }
  return out;
}
