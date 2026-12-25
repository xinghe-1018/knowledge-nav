/**
 * 内容护栏（OUTLINE §8「正确率保障」v1 第 4、5 条）。
 *
 * 三件事：
 * 1) 高风险领域识别（医疗/法律/金融/用药…）：命中即强制 disputed=true，UI 顶部橙条提示
 *    「请咨询专业人士」（§8.5：prompt 与前端双重兜底，不只依赖模型自觉）；
 * 2) 决定要不要跑 T10 自检：confidence=low 或 disputed=true 的内容才送检（§7.2 T10 行）；
 * 3) 调 T10 做一次自检并原样返回 issues —— **本模块不自动改写内容**（§8.4：issues 展示给用户，
 *    改写权在用户；无限重试也不在这里做，重试策略归网关的修复重试 ≤2）。
 *
 * 风险判定的关键词表刻意保守：宁可把「并行算法的诊断」这类技术语境误判为高风险
 * （结果是多一条「未核实」提示），也不放过真正的用药/投资内容 —— 漏判的代价不对称。
 */
import type { T10Output } from '@/services/llm/contracts';
import type { LlmGateway } from '@/services/llm/gateway';
import type { NodeContent } from '@/types';

/** T10 单条问题（与 contracts.ts 的 zT10Output.issues 元素同构）。 */
export type T10Issue = T10Output['issues'][number];

export interface HighRiskDomain {
  /** 领域中文名（展示/日志用）。 */
  domain: string;
  /** 命中即视为高风险的词（中文原词 + 领域专属英文词；比对时统一小写归一，子串匹配）。 */
  keywords: readonly string[];
}

/**
 * 高风险领域关键词表（OUTLINE §8：医疗/法律/金融/用药；另含急救/自杀等危机话题）。
 * 只用「领域内几乎不会误用」的词，避免把普通技术文本判成高危。
 */
export const HIGH_RISK_DOMAINS: readonly HighRiskDomain[] = [
  {
    domain: '医疗与疾病',
    keywords: [
      '医疗',
      '医学',
      '疾病',
      '病症',
      '症状',
      '诊断',
      '治疗',
      '治愈',
      '疗法',
      '癌',
      '肿瘤',
      '糖尿病',
      '高血压',
      '抑郁症',
      '精神疾病',
      '自杀',
      '急救',
      '中毒',
      '感染',
      '疫苗',
      '手术',
      '临床试验',
      // 领域专属英文词（避免把普通技术英文误判：只用医疗语境几乎不会复用的词）
      'chemotherapy', 'insulin', 'oncology', 'diabetes', 'hypertension', 'clinical trial', 'antibiotic',
    ],
  },
  {
    domain: '用药',
    keywords: ['用药', '药物', '药品', '剂量', '处方', '服用', '抗生素', '副作用', '不良反应', '禁忌症', '中药', '保健品',
      'dosage', 'prescription', 'medication', 'pharmaceutical', 'side effect'],
  },
  {
    domain: '法律',
    keywords: ['法律', '法规', '诉讼', '起诉', '律师', '判决', '裁定', '合同', '侵权', '刑法', '民法', '劳动法', '知识产权', '专利', '免责',
      'lawsuit', 'litigation', 'plaintiff', 'defendant', 'attorney', 'copyright infringement'],
  },
  {
    domain: '金融与投资',
    keywords: ['金融', '投资', '理财', '证券', '股票', '基金', '债券', '期货', '收益率', '年化', '杠杆', '保险', '贷款', '利率', '汇率', '加密资产', '税务', '纳税',
      'investment', 'securities', 'hedge fund', 'mutual fund', 'portfolio', 'cryptocurrency', 'interest rate'],
  },
];

/**
 * 判定一段内容是否属于高风险领域。
 * 依据 = label + 正文两处文本（标题往往先于正文暴露领域）；命中返回命中的关键词（去重保序）。
 */
export function assessContentRisk(input: { label: string; markdown: string }): {
  highRisk: boolean;
  matched: string[];
} {
  const text = (input.label + '\n' + input.markdown).toLowerCase();
  const matched: string[] = [];
  const seen = new Set<string>();
  for (const domain of HIGH_RISK_DOMAINS) {
    for (const keyword of domain.keywords) {
      const normalized = keyword.toLowerCase();
      if (seen.has(normalized)) continue;
      if (!text.includes(normalized)) continue;
      seen.add(normalized);
      matched.push(keyword);
    }
  }
  return { highRisk: matched.length > 0, matched };
}

/**
 * 生成后的护栏：高风险 → disputed=true，其余字段原样保留（不改一个字）。
 * 非高风险直接返回原对象（调用方可用引用相等判断「没动过」）。
 */
export function guardNodeContent(content: NodeContent, ctx: { label: string; markdown: string }): NodeContent {
  const risk = assessContentRisk(ctx);
  if (!risk.highRisk) return content;
  return { ...content, disputed: true };
}

/** 是否值得跑 T10 自检：低置信或已标争议（§7.2 T10 只对这类内容串行触发）。 */
export function shouldSelfCheck(content: NodeContent): boolean {
  return content.confidence === 'low' || content.disputed === true;
}

/**
 * 调 T10 自检一次，原样返回 issues（不自动改写、不内部重试）。
 * pass 以 issues 是否为空重新计算，避免模型给出自相矛盾的 pass。
 * 调用方只在 shouldSelfCheck(content) 为真时调用；是否需要重试由调用方/网关决定。
 */
export async function runContentSelfCheck(
  gateway: LlmGateway,
  content: NodeContent,
  options: { signal?: AbortSignal } = {},
): Promise<{ issues: T10Issue[]; pass: boolean }> {
  const result = await gateway.run(
    'T10',
    {
      markdown: content.markdown,
      confidence: content.confidence,
      sources: content.sources.map((source) => ({
        title: source.title,
        type: source.type,
        ...(source.url === undefined ? {} : { url: source.url }),
      })),
      ...(content.disputed === undefined ? {} : { disputed: content.disputed }),
    },
    options.signal === undefined ? undefined : { signal: options.signal },
  );
  const issues = result.output.issues;
  return { issues, pass: issues.length === 0 };
}
