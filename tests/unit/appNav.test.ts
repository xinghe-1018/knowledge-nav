import { describe, expect, it } from 'vitest';
import { routeForEntry } from '@/lib/appNav';
import type { ViewStackEntry } from '@/types';

/**
 * 旧栈项路由推断（m07333）。
 *
 * 历史数据（旧版本写进 viewStack 的、手工导入的）可能带着本版本不认识的 type，
 * 但 nodeId 仍然有效。此时 routeForEntry 必须按内容推断，绝不能落到 '/entry' ——
 * 否则面包屑明明显示「机器学习」，点下去却退回入口（用户实测复现的那条）。
 */
function entry(type: string, extra: Partial<ViewStackEntry> = {}): ViewStackEntry {
  return { viewId: 'view-legacy', enteredAt: 1, type: type as ViewStackEntry['type'], ...extra };
}

describe('routeForEntry 兼容旧栈项类型（m07333）', () => {
  it('不认识的 type + 有效 nodeId → 该节点内容页，而不是入口', () => {
    expect(routeForEntry(entry('node', { nodeId: 'bt-ml' }))).toBe('/node/bt-ml');
    expect(routeForEntry(entry('concept', { nodeId: '机器学习' }))).toBe('/node/' + encodeURIComponent('机器学习'));
  });

  it('不认识的 type + termKey → 术语详细页（优先于 nodeId）', () => {
    expect(routeForEntry(entry('term', { termKey: 'tdd', nodeId: 'bt-ml' }))).toBe('/term/tdd');
  });

  it('不认识的 type 且没有任何 id 线索时才回入口', () => {
    expect(routeForEntry(entry('mystery'))).toBe('/entry');
  });

  it('node-content 缺 nodeId 时也按其余线索推断，不返回 /node/', () => {
    expect(routeForEntry(entry('node-content', { termKey: 'tdd' }))).toBe('/term/tdd');
    expect(routeForEntry(entry('node-content'))).toBe('/entry');
  });

  it('已知类型的行为不变', () => {
    expect(routeForEntry(entry('entry'))).toBe('/entry');
    expect(routeForEntry(entry('tree'))).toBe('/tree');
    expect(routeForEntry(entry('node-content', { nodeId: 'bt-ml' }))).toBe('/node/bt-ml');
    expect(routeForEntry(entry('term-detail', { termKey: 'tdd', nodeId: 'bt-ml' }))).toBe('/term/tdd?node=bt-ml');
  });
});
