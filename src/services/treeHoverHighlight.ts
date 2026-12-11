/**
 * 知识树悬停高亮的 DOM 层实现（M11.3，OUTLINE-M11 §3 D4）。
 *
 * 为什么不用 React state 渲染：M10 版每次悬停都重算 displayNodes（每节点一个新 data 对象）
 * → React Flow 重渲染整批节点；2000 节点时悬停一次要几十毫秒，鼠标一动就掉帧。
 * 现在悬停只做两件事：
 *   ① 容器写 data-hover-id（CSS 规则在 src/index.css，.kn-tree-canvas 前缀）；
 *   ② 给已渲染的 .react-flow__node 包一层写 data-neighbour / data-hovered，
 *      并给内层节点补上原来的类（kn-tree-hover / opacity-30 / opacity-25）——
 *      类名必须保留：M10.1 的 e2e 就是按这些类断言「谁被高亮、谁被淡出」的。
 * 全部是命令式 DOM 写，0 次 React commit。
 *
 * 与「搜索淡出」共存：搜索的淡出是 React 渲染时加的类。悬停只对「邻域之外」追加淡出，
 * 邻域保持原样 —— 但撤销时必须回到悬停前那份基线，而不是无脑删类，否则「悬停一下再移开」
 * 会把搜索结果全点亮。所以进入悬停前把每个节点的淡出基线记进 data-kn-dim-before。
 */
import type { LayoutState } from '@/services/treeFlow';

/** 概念节点淡出用的类（与 M10 完全一致：concept 0.3 / pending 0.25）。 */
export const CONCEPT_DIM_CLASS = 'opacity-30';
export const PENDING_DIM_CLASS = 'opacity-25';
/** 悬停强调环的类（CSS 在 index.css 的 .kn-tree-hover）。 */
export const HOVER_CLASS = 'kn-tree-hover';
/** 标记「这层 wrapper 当前被悬停接管」，撤销时据此判断要不要恢复。 */
const TOUCHED_ATTR = 'knHoverTouched';
/** 悬停前的淡出基线：记录当时生效的类名（'' = 没有淡出）。 */
const DIM_BEFORE_ATTR = 'knDimBefore';
/** 悬停前 band 的内联 opacity 基线。 */
const BAND_BEFORE_ATTR = 'knBandOpacity';

const BAND_NODE_CLASS = 'react-flow__node-band';
const PENDING_NODE_CLASS = 'react-flow__node-pending';

function dimClassOf(wrapper: HTMLElement): string {
  return wrapper.classList.contains(PENDING_NODE_CLASS) ? PENDING_DIM_CLASS : CONCEPT_DIM_CLASS;
}

/**
 * 悬停邻域 = 悬停点自己 + 与它直接相连（且真的渲染出来）的点。
 * 用 allEdges 而不是 edges：「由易到难」视图会整批丢掉 pending 边，
 * 一个只有候选子节点的根节点在 edges 里是孤点，悬停它画面毫无反应（m10313 的根因）。
 */
export function hoverNeighbourIds(layout: LayoutState | null, hoveredId: string | null): Set<string> | null {
  if (layout === null || hoveredId === null) return null;
  const rendered = new Set(layout.nodes.map((node) => node.id));
  const ids = new Set<string>([hoveredId]);
  for (const edge of layout.allEdges) {
    if (edge.source === hoveredId && rendered.has(edge.target)) ids.add(edge.target);
    if (edge.target === hoveredId && rendered.has(edge.source)) ids.add(edge.source);
  }
  return ids;
}

/** 把一个 wrapper 恢复成悬停接管之前的样子。幂等：没接管过就直接返回。 */
function restoreWrapper(wrapper: HTMLElement): void {
  if (wrapper.dataset[TOUCHED_ATTR] !== '1') return;
  wrapper.removeAttribute('data-neighbour');
  wrapper.removeAttribute('data-hovered');
  const pill = wrapper.firstElementChild;
  if (pill instanceof HTMLElement) {
    pill.classList.remove(HOVER_CLASS);
    pill.classList.remove(CONCEPT_DIM_CLASS, PENDING_DIM_CLASS);
    const before = wrapper.dataset[DIM_BEFORE_ATTR] ?? '';
    if (before !== '') pill.classList.add(before);
  }
  const bandBefore = wrapper.dataset[BAND_BEFORE_ATTR];
  if (bandBefore !== undefined) {
    const inner = wrapper.firstElementChild;
    if (inner instanceof HTMLElement) {
      if (bandBefore === '') inner.style.removeProperty('opacity');
      else inner.style.opacity = bandBefore;
    }
  }
  delete wrapper.dataset[TOUCHED_ATTR];
  delete wrapper.dataset[DIM_BEFORE_ATTR];
  delete wrapper.dataset[BAND_BEFORE_ATTR];
}

/**
 * 应用/撤销悬停高亮。幂等：传 null 就是全部撤销；换一个 hoveredId 会先恢复再重新接管。
 * 节点 id 从 .react-flow__node[data-id]（React Flow 自己写的）读，不依赖 React props。
 */
export function applyTreeHoverHighlight(
  container: HTMLElement | null,
  layout: LayoutState | null,
  hoveredId: string | null,
): void {
  if (container === null) return;
  const wrappers = container.querySelectorAll<HTMLElement>('.react-flow__node');
  // 先整体回滚上一轮的接管，再按新悬停重新算 —— 这样「换悬停对象」不会留下上一轮的淡出基线。
  for (const wrapper of wrappers) restoreWrapper(wrapper);
  const neighbours = hoverNeighbourIds(layout, hoveredId);
  if (neighbours === null) {
    container.removeAttribute('data-hover-id');
    return;
  }
  container.dataset.hoverId = hoveredId ?? '';
  for (const wrapper of wrappers) {
    const id = wrapper.dataset.id;
    if (id === undefined) continue;
    const isNeighbour = neighbours.has(id);
    const isHovered = id === hoveredId;
    wrapper.dataset.neighbour = isNeighbour ? '1' : '0';
    if (isHovered) wrapper.dataset.hovered = '1';
    wrapper.dataset[TOUCHED_ATTR] = '1';

    if (wrapper.classList.contains(BAND_NODE_CLASS)) {
      // 难度标尺跟着淡出（M10 就是内层 div 的 opacity 0.25），它自己永远不会被悬停。
      // 必须改内层而不是 wrapper：wrapper 上再乘 0.25 会让「空档已弱化到 0.45」的标尺变成 0.1125。
      const inner = wrapper.firstElementChild;
      if (inner instanceof HTMLElement) {
        wrapper.dataset[BAND_BEFORE_ATTR] = inner.style.opacity;
        inner.style.opacity = '0.25';
      }
      continue;
    }
    const pill = wrapper.firstElementChild;
    if (!(pill instanceof HTMLElement)) continue;
    const dimClass = dimClassOf(wrapper);
    // 记录基线（搜索淡出 / 什么都没淡出）：撤销时按它恢复，不能无脑删类。
    const wasDimmed = pill.classList.contains(dimClass);
    wrapper.dataset[DIM_BEFORE_ATTR] = wasDimmed ? dimClass : '';
    if (isHovered) pill.classList.add(HOVER_CLASS);
    // M10 语义：邻域只是「不额外淡出」，不动它原本的淡出状态（搜索不命中的邻域节点仍然淡着）；
    // 邻域之外一律淡出（concept 0.3 / pending 0.25）。
    if (!isNeighbour) pill.classList.add(dimClass);
  }
}

/** 单测/热重载用：把容器上的悬停痕迹全部清掉。 */
export function clearTreeHoverHighlight(container: HTMLElement | null): void {
  if (container === null) return;
  for (const wrapper of container.querySelectorAll<HTMLElement>('.react-flow__node')) restoreWrapper(wrapper);
  container.removeAttribute('data-hover-id');
}
