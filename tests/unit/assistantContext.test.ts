/**
 * 助手上下文采集（M9，OUTLINE-NEXT §4.2）。
 *
 * 盯住「页面能给出什么就采什么」：
 * - 节点页带 label / canonicalKey / 正文 / 父路径（近→远 ≤6）；
 * - 术语页带 termKey（+ 内存里已缓存的简介，没有就不带）；
 * - 其它页只带 route，绝不臆造节点；
 * - 正文 ≤4000 按段落边界截、选中文字 ≤600 折叠空白。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ASSISTANT_EXCERPT_LIMIT,
  captureAssistantContext,
  nodeIdFromRoute,
  normalizeExcerpt,
  termKeyFromRoute,
  truncateAtParagraph,
} from '@/services/assistant/context';
import { useCognitionStore } from '@/stores/cognitionStore';
import { useViewStore } from '@/stores/viewStore';
import { createConceptNode } from '@/types/factories';
import type { NodeContent } from '@/types';

function addNode(
  label: string,
  options: { parentIds?: string[]; markdown?: string; canonicalKey?: string } = {},
) {
  const node = createConceptNode({
    label,
    kind: 'keyword',
    granularity: 1,
    ...(options.parentIds === undefined ? {} : { parentIds: options.parentIds }),
    ...(options.canonicalKey === undefined ? {} : { canonicalKey: options.canonicalKey }),
  });
  if (options.markdown !== undefined) {
    const content: NodeContent = {
      markdown: options.markdown,
      sources: [],
      confidence: 'medium',
      cachedAt: 1,
    };
    node.content = content;
  }
  useCognitionStore.getState().upsertNode(node);
  return node;
}

beforeEach(() => {
  useCognitionStore.getState().resetCognition();
  useViewStore.getState().resetStack();
});

describe('captureAssistantContext · 节点页', () => {
  it('节点路由带 label / canonicalKey / 正文 / 父路径', () => {
    const parent = addNode('父概念');
    const child = addNode('子概念', { parentIds: [parent.id], markdown: '第一段\n\n第二段' });
    const context = captureAssistantContext({ route: '/node/' + child.id });
    expect(context.route).toBe('/node/' + child.id);
    expect(context.nodeId).toBe(child.id);
    expect(context.nodeLabel).toBe('子概念');
    expect(context.nodeKey).toBe(child.canonicalKey);
    expect(context.markdown).toBe('第一段\n\n第二段');
    expect(context.pathLabels).toEqual(['父概念']);
  });

  it('父路径近→远，最多 6 层', () => {
    let parentId: string | undefined;
    const labels: string[] = [];
    for (let depth = 0; depth < 8; depth += 1) {
      const node = addNode('第' + depth + '层', parentId === undefined ? {} : { parentIds: [parentId] });
      parentId = node.id;
      labels.push(node.label);
    }
    const leaf = addNode('叶子', { parentIds: [parentId as string] });
    const context = captureAssistantContext({ route: '/node/' + leaf.id });
    expect(context.pathLabels).toHaveLength(6);
    expect(context.pathLabels?.[0]).toBe('第7层');
    expect(context.pathLabels?.[5]).toBe('第2层');
  });

  it('正文超过 4000 字按段落边界截断并补省略号', () => {
    const paragraph = '甲'.repeat(100);
    const markdown = Array.from({ length: 60 }, () => paragraph).join('\n\n');
    const node = addNode('长正文', { markdown });
    const context = captureAssistantContext({ route: '/node/' + node.id });
    expect(context.markdown).toBeDefined();
    expect((context.markdown as string).length).toBeLessThanOrEqual(4001);
    expect((context.markdown as string).endsWith('…')).toBe(true);
    expect((context.markdown as string).endsWith('甲…')).toBe(true);
  });

  it('短正文去首尾空白后原样保留', () => {
    const node = addNode('短文', { markdown: '  就这么一句  ' });
    const context = captureAssistantContext({ route: '/node/' + node.id });
    expect(context.markdown).toBe('就这么一句');
  });

  it('节点路由但节点不存在时只带 route（不臆造）', () => {
    const context = captureAssistantContext({ route: '/node/node-not-exist' });
    expect(context).toEqual({ route: '/node/node-not-exist' });
  });

  it('当前路由不是 /node 但视图栈顶是节点内容页时也带节点', () => {
    const node = addNode('栈顶节点', { markdown: '正文' });
    useViewStore.getState().pushView({ type: 'node-content', nodeId: node.id });
    const context = captureAssistantContext({ route: '/entry' });
    expect(context.nodeId).toBe(node.id);
    expect(context.nodeLabel).toBe('栈顶节点');
  });
});

describe('captureAssistantContext · 术语页与其它页', () => {
  it('术语路由解码出 termKey', () => {
    const context = captureAssistantContext({ route: '/term/' + encodeURIComponent('梯度下降') });
    expect(context.termKey).toBe('梯度下降');
    expect(context.route).toBe('/term/' + encodeURIComponent('梯度下降'));
  });

  it('术语页没有已缓存简介时只带 termKey（不触发新生成）', () => {
    const context = captureAssistantContext({ route: '/term/unknown-term' });
    expect(context.termKey).toBe('unknown-term');
    expect(context.markdown).toBeUndefined();
  });

  it('视图栈顶是术语详细页时也带 termKey', () => {
    useViewStore.getState().pushView({ type: 'term-detail', termKey: '过拟合' });
    const context = captureAssistantContext({ route: '/entry' });
    expect(context.termKey).toBe('过拟合');
  });

  it('其它页（知识树）只带 route', () => {
    expect(captureAssistantContext({ route: '/tree' })).toEqual({ route: '/tree' });
  });

  it('无 window 的 node 环境下默认路由是 /，不抛错', () => {
    const context = captureAssistantContext();
    expect(context.route).toBe('/');
    expect(Object.keys(context)).toEqual(['route']);
  });
});

describe('captureAssistantContext · 选中文字', () => {
  it('折叠空白后保留', () => {
    const context = captureAssistantContext({ route: '/tree', excerpt: '  第一行\n 第二行\t第三段 ' });
    expect(context.excerpt).toBe('第一行 第二行 第三段');
  });

  it('超过 600 字截断并补省略号', () => {
    const context = captureAssistantContext({ route: '/tree', excerpt: '字'.repeat(ASSISTANT_EXCERPT_LIMIT + 100) });
    expect(context.excerpt).toBeDefined();
    expect((context.excerpt as string).length).toBe(ASSISTANT_EXCERPT_LIMIT + 1);
    expect((context.excerpt as string).endsWith('…')).toBe(true);
  });

  it('只有空白字符时不写 excerpt 字段', () => {
    const context = captureAssistantContext({ route: '/tree', excerpt: '   \n\t ' });
    expect('excerpt' in context).toBe(false);
  });

  it('normalizeExcerpt 对空串返回 undefined', () => {
    expect(normalizeExcerpt('')).toBeUndefined();
    expect(normalizeExcerpt('ok')).toBe('ok');
  });
});

describe('路由解析与截断工具', () => {
  it('nodeIdFromRoute 只认 /node/:id', () => {
    expect(nodeIdFromRoute('/node/abc')).toBe('abc');
    expect(nodeIdFromRoute('/node/abc/tree')).toBe('abc');
    expect(nodeIdFromRoute('/tree')).toBeUndefined();
    expect(nodeIdFromRoute('/terms')).toBeUndefined();
  });

  it('termKeyFromRoute 只认 /term/:key（含百分号编码）', () => {
    expect(termKeyFromRoute('/term/' + encodeURIComponent('贝叶斯定理'))).toBe('贝叶斯定理');
    expect(termKeyFromRoute('/node/abc')).toBeUndefined();
  });

  it('truncateAtParagraph 未超限原样返回（去首尾空白）', () => {
    expect(truncateAtParagraph('  短文本  ', 100)).toBe('短文本');
  });

  it('truncateAtParagraph 优先在段落边界断，不硬切半段', () => {
    const text = '甲'.repeat(80) + '\n\n' + '乙'.repeat(80);
    const truncated = truncateAtParagraph(text, 100);
    expect(truncated).toBe('甲'.repeat(80) + '…');
  });
});
