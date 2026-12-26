/**
 * 自述诊断（OUTLINE §6.1「自述路径专属」+ §7.2 T2），M1。
 *
 * 流程：用户自述原文 → T2 抽取概念断言（每条带原文 quote 作证据）→ 本地校验
 *   （quote 必须是原文子串、label 必须像一个知识点名称、canonicalKey 必须由 label 归一化、同键去重）→
 *   用户在确认屏逐条改 claim / 删除 / 补充 → 确认后才进测量。
 *
 * 降级（§11.3）：模型给的 quote 对不上原文时**丢弃该条并记警告**，绝不改写原文去凑；
 * 全部丢弃时再要一次（bypassCache），仍失败则返回空断言，由用户手动补充（不阻断流程）。
 */
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { isLikelyConceptLabel } from '@/lib/conceptLabel';
import { isQuoteFromRawText, stripWhitespace } from '@/lib/quote';
import type { Claim, ExtractedClaim, SelfReport } from '@/types';

// 兼容既有调用/测试：引文校验已抽到 lib/quote.ts，与网关的 validateT2 共用同一实现
export { isQuoteFromRawText, stripWhitespace };

/** 断言强弱：同一概念多条断言时保留最强的一条（knows > fuzzy > confused > missing）。 */
const CLAIM_STRENGTH: Record<Claim, number> = {
  knows: 3,
  fuzzy: 2,
  confused: 1,
  missing: 0,
};

export interface DroppedClaim {
  label: string;
  claim: Claim;
  quote: string;
  /** 丢弃原因（中文，可直接展示给用户）。 */
  reason: string;
}

export interface SelfReportDraft {
  direction: string;
  rawText: string;
  claims: ExtractedClaim[];
  /** 被本地校验丢弃的断言，供确认屏提示「模型这几条对不上你的原话」。 */
  dropped: DroppedClaim[];
  /** 降级警告（识别失败、条数截断等）。 */
  warnings: string[];
  confirmed: boolean;
}

/** 只依赖网关的 T2。 */
export interface SelfReportLlm {
  run: (
    task: 'T2',
    input: unknown,
    options?: { signal?: AbortSignal; bypassCache?: boolean },
  ) => Promise<{ output: unknown }>;
}

export interface ExtractSelfReportOptions {
  direction: string;
  rawText: string;
  signal?: AbortSignal;
}

const MAX_CLAIMS = 20;

/** 取消/超时不该被降级吞掉（用户中止就是中止）。 */
function isAbortFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return code === 'aborted' || code === 'timeout';
}

/**
 * 本地校验 + 归一化（纯函数，单测直测）：
 * - quote 非原文子串，或 label 是整句自述而非知识点名称 → 丢弃（reason 说明）；
 * - canonicalKey 强制 = canonicalKeyOf(label)（§6.6 不变式）；
 * - 同一 canonicalKey 只留 claim 最强的一条；
 * - 超过 20 条截断。
 */
export function normalizeSelfReportClaims(
  rawText: string,
  claims: readonly ExtractedClaim[],
): { claims: ExtractedClaim[]; dropped: DroppedClaim[]; warnings: string[] } {
  const dropped: DroppedClaim[] = [];
  const warnings: string[] = [];
  const kept = new Map<string, ExtractedClaim>();
  for (const claim of claims) {
    if (!isQuoteFromRawText(claim.quote, rawText)) {
      dropped.push({
        label: claim.label,
        claim: claim.claim,
        quote: claim.quote,
        reason: '引文不是自述原文的子串（模型可能改写了原话）',
      });
      continue;
    }
    if (!isLikelyConceptLabel(claim.label)) {
      dropped.push({
        label: claim.label,
        claim: claim.claim,
        quote: claim.quote,
        reason: '它更像一句自述，不是可独立提问的知识点名称',
      });
      continue;
    }
    const label = claim.label.trim();
    const canonicalKey = canonicalKeyOf(label);
    const normalized: ExtractedClaim = { canonicalKey, label, claim: claim.claim, quote: claim.quote.trim() };
    const existing = kept.get(canonicalKey);
    if (existing === undefined) {
      kept.set(canonicalKey, normalized);
      continue;
    }
    if (CLAIM_STRENGTH[normalized.claim] > CLAIM_STRENGTH[existing.claim]) {
      kept.set(canonicalKey, normalized);
    }
  }
  let claimsOut = [...kept.values()];
  if (claimsOut.length > MAX_CLAIMS) {
    warnings.push('自述断言超过 ' + MAX_CLAIMS + ' 条，已截断。');
    claimsOut = claimsOut.slice(0, MAX_CLAIMS);
  }
  if (dropped.length > 0) {
    warnings.push('已丢弃 ' + dropped.length + ' 条抽取（引文对不上原文，或不像知识点名称），可在确认屏手动补充。');
  }
  return { claims: claimsOut, dropped, warnings };
}

function asExtracted(value: unknown): ExtractedClaim[] {
  const output = value as { extracted?: unknown } | null;
  const list = output?.extracted;
  if (!Array.isArray(list)) return [];
  return list as ExtractedClaim[];
}

/** 调 T2 抽断言并做本地校验；全部被丢弃时带 bypassCache 再试一次。 */
export async function extractSelfReport(
  llm: SelfReportLlm,
  options: ExtractSelfReportOptions,
): Promise<SelfReportDraft> {
  const input = { direction: options.direction, selfReport: options.rawText };
  const runOnce = async (bypassCache: boolean): Promise<{ claims: ExtractedClaim[]; dropped: DroppedClaim[]; warnings: string[] }> => {
    const result = await llm.run('T2', input, { ...(options.signal === undefined ? {} : { signal: options.signal }), bypassCache });
    return normalizeSelfReportClaims(options.rawText, asExtracted(result.output));
  };

  let parsed: { claims: ExtractedClaim[]; dropped: DroppedClaim[]; warnings: string[] };
  try {
    parsed = await runOnce(false);
    if (parsed.claims.length === 0 && parsed.dropped.length > 0) {
      // 全是无效抽取（quote 对不上或把整句自述当概念）：模型可能整批跑偏，重试一次仍不行就交给用户手动补。
      parsed = await runOnce(true);
      if (parsed.claims.length === 0) {
        parsed = {
          ...parsed,
          warnings: [...parsed.warnings, '自述识别两次都没有得到合格的概念，请手动补充你会的概念。'],
        };
      }
    }
    if (parsed.claims.length === 0 && parsed.dropped.length === 0) {
      parsed = {
        ...parsed,
        warnings: [...parsed.warnings, '没有从自述里识别出概念，可直接小测或手动补充。'],
      };
    }
  } catch (error) {
    if (isAbortFailure(error)) throw error;
    // §11.3 降级：T2 失败不阻断流程，确认屏仍可手动补充断言后进测量
    parsed = {
      claims: [],
      dropped: [],
      warnings: ['自述识别失败（模型或网络不可用），请手动补充你会的概念，或直接去小测。'],
    };
  }
  return {
    direction: options.direction,
    rawText: options.rawText,
    claims: parsed.claims,
    dropped: parsed.dropped,
    warnings: parsed.warnings,
    confirmed: false,
  };
}

/* ---------------------------- 确认屏可编辑操作 ---------------------------- */

/** 改某条断言的 claim（knows/fuzzy/confused/missing）。 */
export function setClaimValue(draft: SelfReportDraft, canonicalKey: string, claim: Claim): SelfReportDraft {
  return {
    ...draft,
    claims: draft.claims.map((item) => (item.canonicalKey === canonicalKey ? { ...item, claim } : item)),
  };
}

/** 删除某条断言（模型可能判错，用户可删）。 */
export function removeClaim(draft: SelfReportDraft, canonicalKey: string): SelfReportDraft {
  return { ...draft, claims: draft.claims.filter((item) => item.canonicalKey !== canonicalKey) };
}

/**
 * 手动补充断言：用户输入的概念一定来自他本人，quote 用 label 本身（自述路径的原文证据）。
 * 同 canonicalKey 已存在时按 claim 覆盖（用户最新意图优先）。
 */
export function addManualClaim(draft: SelfReportDraft, input: { label: string; claim: Claim }): SelfReportDraft {
  const label = input.label.trim();
  if (label.length === 0) return draft;
  const canonicalKey = canonicalKeyOf(label);
  const claim: ExtractedClaim = { canonicalKey, label, claim: input.claim, quote: label };
  const others = draft.claims.filter((item) => item.canonicalKey !== canonicalKey);
  return { ...draft, claims: [...others, claim] };
}

/** 确认屏是否可提交：至少要有自述原文与方向（断言可以为空，转直选测量）。 */
export function canConfirmSelfReport(draft: SelfReportDraft): boolean {
  return draft.direction.trim().length > 0 && draft.rawText.trim().length > 0;
}

/** 用户点「确认无误」→ 生成 SelfReport（confirmedByUser=true）。 */
export function confirmSelfReport(draft: SelfReportDraft): SelfReport {
  if (!canConfirmSelfReport(draft)) {
    throw new Error('自述不完整：缺少方向或自述原文，无法确认');
  }
  return {
    rawText: draft.rawText,
    extracted: draft.claims,
    confirmedByUser: true,
  };
}

/** 测量只验证 knows/fuzzy；confused/missing 不考（§6.1），但保留在 SelfReport 里作谱系初始化。 */
export function measurableClaims(claims: readonly ExtractedClaim[]): ExtractedClaim[] {
  return claims.filter((item) => item.claim === 'knows' || item.claim === 'fuzzy');
}
