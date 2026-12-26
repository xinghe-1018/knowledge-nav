/**
 * 谱系证据写入（OUTLINE §6.4，M4 落码）。
 *
 * 所有函数只做「把一次交互翻译成 Evidence + 状态补丁」，不判断对错、不做 Elo 计算
 * （quiz 的 mastery/confidence/theta 由 M1 measurement/quizEngine 算好后传进来）。
 * 证据优先级门控在 cognitionStore.appendEvidence 里统一实现，本层不重复实现，
 * 以免出现「两处阈值不一致」的漂移。
 */
import { conceptConfidence, initialConceptTheta, userMarkConfidence } from '@/services/elo';
import { useCognitionStore } from '@/stores/cognitionStore';
import type { Claim, Evidence, EvidenceSource, Mastery, UserNodeState } from '@/types';

/** 内容页停留超过 20s 视为「学过」（§6.4）。 */
export const STUDIED_DWELL_MS = 20_000;

/** 用户可显式标记的三档（applied 由 quiz/自评推断，不在按钮里给）。 */
export type UserMark = 'understood' | 'blurry' | 'confused';

/**
 * 自述 → 初始档位（§6.4「self-report 最弱，仅初始化」）。
 * 档位由 elo.ts 的 θ_c 自述初始值反推 confidence（conceptConfidence）后按 §9.6 的 mastery 口径落档：
 * knows 200→0.76 understood / fuzzy 0→0.5 blurry / confused −200→0.24 confused / missing −400→0.12 unknown。
 * missing 不写任何「已掌握」档，只写低 confidence，避免把「没听过」误标成 confused。
 */
const CLAIM_LABEL: Record<Claim, string> = {
  knows: '比较熟悉',
  fuzzy: '听过但说不清',
  confused: '容易混淆',
  missing: '基本没听过',
};

/** 用户自己点的三档 → 抽屉里给人看的说法。 */
const USER_MARK_LABEL: Record<UserMark, string> = {
  understood: '理解',
  blurry: '模糊',
  confused: '混淆',
};

const SELF_REPORT_MASTERY: Record<Claim, Mastery> = {
  knows: 'understood',
  fuzzy: 'blurry',
  confused: 'confused',
  missing: 'unknown',
};

function state() {
  return useCognitionStore.getState();
}

/** 节点不存在时静默跳过（悬空 id 不应产生孤儿状态；正常调用方总是先建节点）。 */
function nodeExists(nodeId: string): boolean {
  return state().nodes[nodeId] !== undefined;
}

/** 打开节点内容页：exposure none→seen、visitCount+1、记 behavior 证据（无 delta）。 */
export function recordNodeOpen(nodeId: string): void {
  if (!nodeExists(nodeId)) return;
  const at = Date.now();
  const current = state().ensureState(nodeId);
  // 已在 seen/studied 不回退（§6.4 只做升级，不做降级）。
  state().patchState(nodeId, {
    exposure: current.exposure === 'none' ? 'seen' : current.exposure,
    visitCount: current.visitCount + 1,
  });
  state().appendEvidence(nodeId, {
    source: 'behavior',
    at,
    detail: '打开了这个知识点',
  });
}

export interface StudiedContext {
  dwellMs: number;
  reachedBottom: boolean;
}

/**
 * 内容页「学过」：停留 >20s 或滚动到底 → exposure=studied。
 * 不满足条件时不写证据（避免把短停留误记成学习行为）。
 */
export function recordNodeStudied(nodeId: string, ctx: StudiedContext): void {
  if (!nodeExists(nodeId)) return;
  const studied = ctx.dwellMs > STUDIED_DWELL_MS || ctx.reachedBottom;
  if (!studied) return;
  const at = Date.now();
  state().ensureState(nodeId);
  state().patchState(nodeId, { exposure: 'studied' });
  state().appendEvidence(nodeId, {
    source: 'behavior',
    at,
    detail: ctx.reachedBottom
      ? '读到了页面底部'
      : '在页面停留了 ' + String(Math.max(1, Math.round(ctx.dwellMs / 1000))) + ' 秒',
  });
  // 访问次数只由 recordNodeOpen 计一次，studied 事件不重复累加。
}

export interface QuizEvidenceInput {
  mastery: Mastery;
  confidence: number;
  /** 概念级 Elo θ_c（§6.1）；设置 confidenceMode=elo 时由 measurement 更新。 */
  theta?: number;
  detail: string;
}

/** 小测验证据（强证据）：mastery=unknown 时不写 mastery，避免把「没测出来」当成「不会」。 */
export function recordQuizEvidence(nodeId: string, input: QuizEvidenceInput): void {
  if (!nodeExists(nodeId)) return;
  const evidence: Evidence = {
    source: 'quiz',
    at: Date.now(),
    detail: input.detail,
    delta: {
      ...(input.mastery === 'unknown' ? {} : { mastery: input.mastery }),
      confidence: input.confidence,
      ...(input.theta === undefined ? {} : { theta: input.theta }),
    },
  };
  state().appendEvidence(nodeId, evidence);
}

export function activeUserMark(userState: UserNodeState | undefined): UserMark | undefined {
  if (userState === undefined) return undefined;
  for (let i = userState.evidence.length - 1; i >= 0; i -= 1) {
    const evidence = userState.evidence[i];
    if (evidence.source !== 'user-mark') continue;
    const value = evidence.delta?.mastery;
    if (value === 'understood' || value === 'blurry' || value === 'confused') return value;
  }
  return undefined;
}

export interface SetUserMarkResult {
  /** 同一判断重复按下时不写任何记录，changed=false。 */
  changed: boolean;
  /** 撤回这次判断。若期间又写入了新的状态，返回 false 且不覆盖新记录。 */
  undo: () => boolean;
}

/**
 * 用户显式标记（最强证据）：直接覆盖 mastery/confidence（§6.4）。
 * 数值来自 elo.USER_MARK_CONFIDENCE：understood 0.95 / blurry 0.5 / confused 0.2。
 *
 * 自学判断是「我的当前判断」，不是投票：重复按同一档是 no-op，改选替换之前那条
 * user-mark（测验/行为证据一条不删），避免 6→7→8 地把同一按钮点成叠加证据。
 * 返回可撤销句柄；undo 只在状态没有被后续写入改变时恢复整个旧状态。
 */
export function setUserMark(nodeId: string, mark: UserMark, detail?: string): SetUserMarkResult {
  const noop: SetUserMarkResult = { changed: false, undo: () => false };
  if (!nodeExists(nodeId)) return noop;
  state().ensureState(nodeId);
  const current = state().states[nodeId];
  if (current === undefined) return noop;
  if (activeUserMark(current) === mark) return noop;
  const confidence = userMarkConfidence(mark) ?? 0.5;
  const evidence: Evidence = {
    source: 'user-mark',
    at: Date.now(),
    detail: detail ?? '我标记为「' + USER_MARK_LABEL[mark] + '」',
    delta: { mastery: mark, confidence },
  };
  const next: UserNodeState = {
    ...current,
    evidence: [...current.evidence.filter((item) => item.source !== 'user-mark'), evidence],
    mastery: mark,
    confidence,
    lastVisitedAt: evidence.at,
  };
  useCognitionStore.setState((store) => ({ states: { ...store.states, [nodeId]: next } }));
  return {
    changed: true,
    undo: () => {
      // 对象身份是乐观锁：任何 appendEvidence / patchState 都会产生新的 state 对象。
      if (state().states[nodeId] !== next) return false;
      useCognitionStore.setState((store) => ({ states: { ...store.states, [nodeId]: current } }));
      return true;
    },
  };
}
/**
 * 用户纠错：追加 correction 证据并置 node.userFlag.corrected=true（§6.4）。
 * 刻意的取舍：correction 不改 mastery/confidence——它质疑的是「内容对不对」，
 * 不是「我会不会」；掌握度仍由 quiz/user-mark 决定，避免纠错把学习状态一并抹掉。
 */
export function recordCorrection(nodeId: string, detail: string): void {
  if (!nodeExists(nodeId)) return;
  state().appendEvidence(nodeId, {
    source: 'correction',
    at: Date.now(),
    detail: '我纠错：' + detail,
  });
  const node = state().nodes[nodeId];
  if (node === undefined) return;
  state().upsertNode({ ...node, userFlag: { ...node.userFlag, corrected: true } });
}

/**
 * 自述初始化（最弱证据）：只写初始 θ_c 与初始档位，不覆盖之后任何更强证据。
 * elo 设置下 θ_c 直接来自 CONCEPT_THETA_BY_CLAIM（knows+200/fuzzy 0/confused−200/missing−400）。
 */
export function initializeFromSelfReport(nodeId: string, claim: Claim): void {
  if (!nodeExists(nodeId)) return;
  const theta = initialConceptTheta(claim);
  state().appendEvidence(nodeId, {
    source: 'self-report',
    at: Date.now(),
    detail: '自述：' + CLAIM_LABEL[claim],
    delta: {
      mastery: SELF_REPORT_MASTERY[claim],
      confidence: conceptConfidence(theta),
      theta,
    },
  });
}

/* -------------------------------------------------------------------------- */
/* 学习记录摘要（谱系面板用）                                                  */
/* -------------------------------------------------------------------------- */

/**
 * 学习记录摘要：把「一条条流水」收成用户真能用的信息——
 * 小测几次/答对几道、打开几次、标记/纠错几次、一共学了几天、掌握度怎么变的。
 * 逐条明细仍保留，但折叠起来按需展开（m08649：用户说逐条流水「没什么大用」）。
 */
export interface EvidenceSummary {
  total: number;
  bySource: Record<EvidenceSource, number>;
  quizTotal: number;
  quizCorrect: number;
  /** 有学习记录的不同日期数（按本地时区算「天」）。 */
  studiedDays: number;
  /** 掌握度演变（按时间升序、去掉连续重复）；最后一项恒为当前掌握度。 */
  trajectory: Mastery[];
  lastAt?: number;
}

const QUIZ_CORRECT_PREFIX = '小测：答对';

export function summarizeEvidence(evidence: Evidence[], currentMastery: Mastery): EvidenceSummary {
  const bySource: Record<EvidenceSource, number> = {
    'self-report': 0,
    quiz: 0,
    behavior: 0,
    'user-mark': 0,
    correction: 0,
  };
  const days = new Set<string>();
  let lastAt: number | undefined;
  for (const item of evidence) {
    bySource[item.source] += 1;
    const date = new Date(item.at);
    days.add(date.getFullYear() + '-' + (date.getMonth() + 1) + '-' + date.getDate());
    if (lastAt === undefined || item.at > lastAt) lastAt = item.at;
  }
  const trajectory: Mastery[] = [];
  for (const item of [...evidence].sort((a, b) => a.at - b.at)) {
    const mastery = item.delta?.mastery;
    if (mastery === undefined) continue;
    if (trajectory.at(-1) !== mastery) trajectory.push(mastery);
  }
  if (trajectory.at(-1) !== currentMastery) trajectory.push(currentMastery);
  const quiz = evidence.filter((item) => item.source === 'quiz');
  return {
    total: evidence.length,
    bySource,
    quizTotal: quiz.length,
    quizCorrect: quiz.filter((item) => item.detail.startsWith(QUIZ_CORRECT_PREFIX)).length,
    studiedDays: days.size,
    trajectory,
    ...(lastAt === undefined ? {} : { lastAt }),
  };
}

function pad2(value: number): string {
  return value < 10 ? '0' + value : String(value);
}

/** 记录时间：今天/昨天写「今天 09:12」，再往前写「12月7日 18:03」，跨年带年份。 */
export function formatEvidenceTime(at: number, now = Date.now()): string {
  const date = new Date(at);
  const current = new Date(now);
  const time = pad2(date.getHours()) + ':' + pad2(date.getMinutes());
  const dayStart = new Date(current.getFullYear(), current.getMonth(), current.getDate()).getTime();
  const targetDay = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDiff = Math.round((dayStart - targetDay) / 86_400_000);
  if (dayDiff === 0) return '今天 ' + time;
  if (dayDiff === 1) return '昨天 ' + time;
  if (date.getFullYear() === current.getFullYear()) {
    return date.getMonth() + 1 + '月' + date.getDate() + '日 ' + time;
  }
  return date.getFullYear() + '年' + (date.getMonth() + 1) + '月' + date.getDate() + '日 ' + time;
}
