/**
 * 助手上下文采集（M9，OUTLINE-NEXT §4.2）。
 *
 * 口径：**页面能给出什么就采什么**，不抓 DOM 全文、不做埋点：
 * - 节点内容页：节点 label / canonicalKey / 已缓存正文（按段落边界截到 4000 字）/ 父路径（近→远 ≤6）；
 * - 术语详细页：术语 key + 内存里已缓存的简介正文（peekTermBrief，不触发新生成）；
 * - 其它页（入口/树/设置…）：只带当前路由，不臆造节点；
 * - 选中文字由调用方从 window.getSelection() 传进来（excerpt），只保留 1–600 字。
 *
 * 隐私（AGENTS 铁律 5 / §4.2）：这些字段只交给用户自己配置的端点；不写日志、不进导出文件
 * （导出文件里只有问答历史文本本身）。
 */
import { parentPathOf } from '@/services/nodeContent';
import { peekTermBrief } from '@/services/termLookup';
import { useCognitionStore } from '@/stores/cognitionStore';
import { currentView } from '@/stores/viewStore';

/** 正文最多带多少字（按段落边界截断）。 */
export const ASSISTANT_MARKDOWN_LIMIT = 4000;
/** 选中文字最多带多少字（§4.2：1–600）。 */
export const ASSISTANT_EXCERPT_LIMIT = 600;
/** 父路径最多带几层（近 → 远，§4.2）。 */
export const ASSISTANT_PATH_LABEL_LIMIT = 6;

/**
 * 一次提问附带的页面上下文。字段全部可空：给不出就不写，绝不编造。
 * Phase 2 的 zT12Context 按同一形状落地（OUTLINE-NEXT §4.3），这里先用手写接口，避免提前改契约。
 */
export interface AssistantContext {
  /** 用户提问时所在路由（pathname），永远有值。 */
  route: string;
  /** 当前节点 id（节点内容页 / 视图栈顶是节点内容页时）。 */
  nodeId?: string;
  /** 当前节点标题。 */
  nodeLabel?: string;
  /** 当前节点归一化概念键。 */
  nodeKey?: string;
  /** 当前节点已缓存正文（≤4000 字，按段落边界截断）。 */
  markdown?: string;
  /** 用户选中的文字（≤600 字）。 */
  excerpt?: string;
  /** 术语详细页的术语键。 */
  termKey?: string;
  /** 父路径标签（近 → 远，≤6 层）。 */
  pathLabels?: string[];
}

export interface CaptureAssistantContextOptions {
  /** 覆盖路由（测试 / 「引用当前页」按钮在非路由环境下用），缺省读 window.location.pathname。 */
  route?: string;
  /** 用户选中的文字（原样传入，内部折叠空白并截到 600 字）。 */
  excerpt?: string;
}

const NODE_ROUTE = /^\/node\/([^/?#]+)/;
const TERM_ROUTE = /^\/term\/([^/?#]+)/;

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** /node/:id → 节点 id；其它路由返回 undefined。 */
export function nodeIdFromRoute(route: string): string | undefined {
  const matched = NODE_ROUTE.exec(route);
  return matched === null || matched[1] === undefined ? undefined : decodeSegment(matched[1]);
}

/** /term/:key → 术语键；其它路由返回 undefined。 */
export function termKeyFromRoute(route: string): string | undefined {
  const matched = TERM_ROUTE.exec(route);
  return matched === null || matched[1] === undefined ? undefined : decodeSegment(matched[1]);
}

function readRoute(): string {
  if (typeof window === 'undefined') return '/';
  return window.location.pathname.length > 0 ? window.location.pathname : '/';
}

/**
 * 按段落边界截断：优先在 \n\n / \n 处断开（截断后仍保留大半内容才这么断），
 * 否则硬截；被截断时补一个省略号，让模型知道后面还有。
 */
export function truncateAtParagraph(text: string, limit: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  const head = trimmed.slice(0, limit);
  const paragraph = head.lastIndexOf('\n\n');
  const line = head.lastIndexOf('\n');
  const boundary = paragraph >= 0 ? paragraph : line;
  const body = boundary > Math.floor(limit / 2) ? head.slice(0, boundary) : head;
  return body.trimEnd() + '…';
}

/** 折叠空白并截到 excerpt 上限；空串返回 undefined（调用方据此不写这个字段）。 */
export function normalizeExcerpt(text: string): string | undefined {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length === 0) return undefined;
  return collapsed.length <= ASSISTANT_EXCERPT_LIMIT
    ? collapsed
    : collapsed.slice(0, ASSISTANT_EXCERPT_LIMIT).trimEnd() + '…';
}

/**
 * 采集当前页面的助手上下文。
 *
 * 节点识别顺序：路由 /node/:id → 视图栈顶 node-content 的 nodeId（树/入口等页面没有节点就不带）。
 * 术语同理：路由 /term/:key → 视图栈顶 term-detail 的 termKey。
 */
export function captureAssistantContext(opts: CaptureAssistantContextOptions = {}): AssistantContext {
  const route = opts.route ?? readRoute();
  const view = currentView();
  const context: AssistantContext = { route };

  const routeNodeId = nodeIdFromRoute(route);
  const viewNodeId = view !== undefined && view.type === 'node-content' ? view.nodeId : undefined;
  const nodeId = routeNodeId ?? viewNodeId;
  const nodes = useCognitionStore.getState().nodes;
  const node = nodeId === undefined ? undefined : nodes[nodeId];
  if (node !== undefined) {
    context.nodeId = node.id;
    context.nodeLabel = node.label;
    context.nodeKey = node.canonicalKey;
    const markdown = node.content?.markdown;
    if (markdown !== undefined && markdown.trim().length > 0) {
      context.markdown = truncateAtParagraph(markdown, ASSISTANT_MARKDOWN_LIMIT);
    }
    const pathLabels = parentPathOf(node.id, nodes).slice(0, ASSISTANT_PATH_LABEL_LIMIT);
    if (pathLabels.length > 0) context.pathLabels = pathLabels;
  }

  const routeTermKey = termKeyFromRoute(route);
  const viewTermKey = view !== undefined && view.type === 'term-detail' ? view.termKey : undefined;
  const termKey = routeTermKey ?? viewTermKey;
  if (termKey !== undefined) {
    context.termKey = termKey;
    if (context.markdown === undefined) {
      const brief = peekTermBrief(termKey);
      if (brief !== undefined && brief.trim().length > 0) {
        context.markdown = truncateAtParagraph(brief, ASSISTANT_MARKDOWN_LIMIT);
      }
    }
  }

  if (opts.excerpt !== undefined) {
    const excerpt = normalizeExcerpt(opts.excerpt);
    if (excerpt !== undefined) context.excerpt = excerpt;
  }

  return context;
}
