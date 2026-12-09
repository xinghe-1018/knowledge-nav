import type { EdgeType, Mastery, NodeKind, Relation } from '@/types';
import type { IconName } from '@/components/ui/Icon';

/** §9.1 预设 12 个热门方向。 */
export const PRESET_DIRECTIONS = [
  '数学', '物理', '计算机', '经济学', '心理学', '历史',
  '生物', '化学', '法学', '医学', '语言学', '哲学',
] as const;

/** 演示自述（/onboarding 预览用，T2 从中抽取概念）。 */
export const DEMO_SELF_REPORT =
  '我看过一些机器学习的科普视频，知道梯度下降大概是沿负梯度方向更新参数。但数学比较模糊，没系统学过线性代数和偏导数。做过两个小项目，调过学习率，但对损失函数和过拟合的理解很混淆。';

export const DEMO_NODE = {
  label: '梯度下降',
  canonicalKey: '梯度下降',
  granularity: 2,
  parentPath: ['机器学习', '优化方法'],
};

export const DEMO_TERM = { termKey: '偏导数', label: '偏导数', context: '梯度下降' };

export interface DemoNode {
  id: string;
  label: string;
  kind: NodeKind;
  mastery: Mastery;
  granularity: number;
}
export interface DemoEdge { from: string; to: string; type: EdgeType }

/** 知识树预览小图（静态布局，ELK 算法属 M3，不在本轮）。 */
export const DEMO_GRAPH: { nodes: DemoNode[]; edges: DemoEdge[] } = {
  nodes: [
    { id: '机器学习', label: '机器学习', kind: 'direction', mastery: 'understood', granularity: 1 },
    { id: '线性代数', label: '线性代数', kind: 'direction', mastery: 'unknown', granularity: 1 },
    { id: '优化方法', label: '优化方法', kind: 'keyword', mastery: 'blurry', granularity: 2 },
    { id: '梯度下降', label: '梯度下降', kind: 'keyword', mastery: 'understood', granularity: 2 },
    { id: '损失函数', label: '损失函数', kind: 'keyword', mastery: 'blurry', granularity: 2 },
    { id: '过拟合', label: '过拟合', kind: 'keyword', mastery: 'confused', granularity: 2 },
    { id: '正则化', label: '正则化', kind: 'keyword', mastery: 'unknown', granularity: 2 },
    { id: '凸优化', label: '凸优化', kind: 'keyword', mastery: 'unknown', granularity: 2 },
    { id: '学习率', label: '学习率', kind: 'term', mastery: 'applied', granularity: 3 },
    { id: '偏导数', label: '偏导数', kind: 'term', mastery: 'confused', granularity: 3 },
    { id: '随机梯度下降', label: '随机梯度下降', kind: 'term', mastery: 'blurry', granularity: 3 },
  ],
  edges: [
    { from: '机器学习', to: '优化方法', type: 'parent' },
    { from: '机器学习', to: '线性代数', type: 'related' },
    { from: '优化方法', to: '梯度下降', type: 'parent' },
    { from: '损失函数', to: '梯度下降', type: 'prerequisite' },
    { from: '梯度下降', to: '学习率', type: 'related' },
    { from: '偏导数', to: '梯度下降', type: 'prerequisite' },
    { from: '梯度下降', to: '随机梯度下降', type: 'related' },
    { from: '损失函数', to: '过拟合', type: 'related' },
    { from: '过拟合', to: '正则化', type: 'application' },
    { from: '梯度下降', to: '凸优化', type: 'confusable' },
    { from: '优化方法', to: '凸优化', type: 'related' },
  ],
};

export const RELATION_META: Record<Relation, { label: string; icon: IconName }> = {
  subtopic: { label: '下钻', icon: 'arrow-down' },
  prerequisite: { label: '前置', icon: 'corner-up-left' },
  related: { label: '相关', icon: 'link' },
  confusable: { label: '易混', icon: 'repeat' },
  application: { label: '应用', icon: 'zap' },
};

export const EDGE_META: Record<EdgeType, { label: string; className: string; dashed: boolean }> = {
  prerequisite: { label: '前置', className: 'stroke-ink-soft', dashed: false },
  related: { label: '相关', className: 'stroke-muted', dashed: true },
  confusable: { label: '易混', className: 'stroke-mastery-blurry', dashed: true },
  application: { label: '应用', className: 'stroke-mastery-understood', dashed: false },
  parent: { label: '父子', className: 'stroke-line-strong', dashed: false },
};
