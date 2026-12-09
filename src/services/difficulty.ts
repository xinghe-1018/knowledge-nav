/**
 * 知识难度（2026-12-09 m06170 用户：「这些术语和知识点看看能不能也按照难易程度在知识树排序，
 * 另外在学习过程中对这种不同难易程度的知识点也要做标注」）。
 *
 * 为什么单独一层：难度有三种来源，必须收敛成一个「1–5 级」的稳定口径，界面只认这个口径：
 *   ① 模型给的（T5 候选 / T6 正文各自附带 difficulty 1–5）——最可信；
 *   ② 没有模型值时按树深估算（大方向 1 → 越往下越难），这样老数据/离线数据也有难度可看；
 *   ③ 术语没有自己的 T 任务，取「提到它的知识点里最难的那一个」作为术语难度（如实反映它出现在什么深度）。
 *
 * 等级语义与 T3 的题目难度同一刻度（QuizDifficulty 1–5），但表述换成学习口吻：
 * 入门 / 基础 / 进阶 / 深入 / 挑战。颜色是「难度色阶」，与层级色（蓝/青/紫/锈/灰）分开，
 * 避免和「颜色 = 这是什么层级」冲突（§12.as）。
 */
import type { ConceptNode, QuizDifficulty } from '@/types';

export const DIFFICULTY_MIN = 1;
export const DIFFICULTY_MAX = 5;

export const DIFFICULTY_LEVELS: readonly QuizDifficulty[] = [1, 2, 3, 4, 5];

export interface DifficultyMeta {
  level: QuizDifficulty;
  /** 界面用中文档名（「进阶」）。 */
  label: string;
  /** 紧凑场景的短标签（图例/胶囊）。 */
  short: string;
  /** 难度色阶（与层级色刻意错开）。 */
  color: string;
  hint: string;
}

export const DIFFICULTY_META: Record<QuizDifficulty, DifficultyMeta> = {
  1: { level: 1, label: '入门', short: '易', color: '#0f766e', hint: '第一次接触也能看懂的起点，几乎不需要前置' },
  2: { level: 2, label: '基础', short: '较易', color: '#4d7c0f', hint: '要一点前置知识，按定义与例子就能掌握' },
  3: { level: 3, label: '进阶', short: '中', color: '#b45309', hint: '要结合两三个概念来理解，或有一步推导' },
  4: { level: 4, label: '深入', short: '较难', color: '#c2410c', hint: '涉及细节、边界条件或多步推理' },
  5: { level: 5, label: '挑战', short: '难', color: '#9f1239', hint: '前沿/研究级，常与其他领域交叉' },
};

export function clampDifficulty(value: number): QuizDifficulty {
  if (!Number.isFinite(value)) return 2;
  return Math.min(DIFFICULTY_MAX, Math.max(DIFFICULTY_MIN, Math.round(value))) as QuizDifficulty;
}

export function difficultyLabel(level: QuizDifficulty): string {
  return DIFFICULTY_META[level].label;
}

/** 难度来源：model = 模型给的；structure = 按树深估算（界面要如实标出这个差别）。 */
export type DifficultySource = 'model' | 'structure';

export interface NodeDifficulty {
  level: QuizDifficulty;
  source: DifficultySource;
}

/**
 * 按树深估算难度：大方向（depth 0）= 1，每往下一层 +1，封顶 5。
 * 这是兜底口径，不是「真实难度」——界面上用「按层级估算」字样区分。
 */
export function estimateDifficultyByStructure(input: { kind: ConceptNode['kind']; depth: number }): QuizDifficulty {
  const depth = Math.max(0, Math.round(input.depth));
  if (input.kind === 'term') return clampDifficulty(depth + 1);
  return clampDifficulty(depth + 1);
}

/**
 * 一个知识点的难度：优先用模型给的 difficulty，缺失时按树深估算。
 * @param depth 该节点在当前主父树里的深度（调用方从 knowledgeTree 拿到；不确定就传 notion 0）。
 */
export function resolveNodeDifficulty(
  node: Pick<ConceptNode, 'difficulty' | 'kind'>,
  depth: number,
): NodeDifficulty {
  // 夹到 1–5：导入/旧数据里出现 0、6 或非数字时，界面查表会拿到 undefined 并整页崩，这里兜住。
  if (node.difficulty !== undefined) return { level: clampDifficulty(node.difficulty), source: 'model' };
  return { level: estimateDifficultyByStructure({ kind: node.kind, depth }), source: 'structure' };
}

/**
 * 没有树深信息时的节点难度（术语库、候选卡这类只有节点本身的场景）：
 * 模型给了就用，否则按 granularity 估（0 方向 → 1，3 深层 → 4）。
 */
export function difficultyOfNodeShallow(
  node: Pick<ConceptNode, 'difficulty' | 'granularity'>,
): QuizDifficulty {
  if (node.difficulty !== undefined) return clampDifficulty(node.difficulty);
  return clampDifficulty(node.granularity + 1);
}

/** 术语难度：取「提到它的知识点里最难的那一个」（没有提及时按 2 处理 = 基础）。 */
export function aggregateTermDifficulty(levels: readonly QuizDifficulty[]): QuizDifficulty {
  if (levels.length === 0) return 2;
  return levels.reduce<QuizDifficulty>((hardest, level) => (level > hardest ? level : hardest), 1);
}

/**
 * 节点在 cognitionStore 里的深度（沿 parentIds 上溯，成环安全）。
 * 节点页没有现成的树模型，用它给「按层级估算」兜底。
 */
export function nodeDepthOf(nodes: Readonly<Record<string, ConceptNode>>, nodeId: string): number {
  const seen = new Set<string>([nodeId]);
  let depth = 0;
  let cursor = nodes[nodeId];
  while (cursor !== undefined && depth < 32) {
    const parentId = cursor.parentIds.find((id) => nodes[id] !== undefined && !seen.has(id));
    if (parentId === undefined) break;
    seen.add(parentId);
    depth += 1;
    cursor = nodes[parentId];
  }
  return depth;
}

/** 难度排序比较器（由易到难；同难度按 label 中文序，保证确定性）。 */
export function compareByDifficulty<T>(
  a: T,
  b: T,
  levelOf: (item: T) => QuizDifficulty,
  labelOf: (item: T) => string,
): number {
  const diff = levelOf(a) - levelOf(b);
  if (diff !== 0) return diff;
  return labelOf(a).localeCompare(labelOf(b), 'zh-Hans-CN');
}
