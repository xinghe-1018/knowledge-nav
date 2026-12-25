import { NoObjectGeneratedError } from 'ai';
import { z } from 'zod';
import { canonicalKeyOf } from '@/lib/canonicalKey';
import { REPAIR_RETRY_LIMIT, RETRY_BASE_DELAY_MS, TRANSPORT_RETRY_LIMIT } from '@/lib/constants';
import { getSettings } from '@/stores/settingsStore';
import type { Settings } from '@/types';
import { buildCacheKey, llmCache, stableStringify, type LlmCache } from './cache';
import { TASK_SPECS, type TaskContracts } from './contracts';
import { costLedger, type CostLedger } from './cost';
import { buildMessages, buildRepairMessage } from './prompts';
import { createAiSdkProvider } from './providers/aiSdk';
import { createMockProvider } from './providers/mock';
import type { ChatMessage, LlmProvider } from './providers/types';
import type { LlmTaskId } from './tasks';

/** 网关错误分类：调用方据此决定降级路径（OUTLINE §11.3），不得静默失败。 */
export type LlmErrorCode = 'invalid_input' | 'invalid_output' | 'network' | 'auth' | 'timeout' | 'aborted';

export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly task: LlmTaskId;
  readonly attempts: number;
  readonly lastRaw?: string;

  constructor(
    code: LlmErrorCode,
    task: LlmTaskId,
    attempts: number,
    message: string,
    options: { lastRaw?: string; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'LlmError';
    this.code = code;
    this.task = task;
    this.attempts = attempts;
    this.lastRaw = options.lastRaw;
  }
}

export interface TaskUsage {
  promptTokens: number;
  completionTokens: number;
}

export interface TaskResult<O> {
  task: LlmTaskId;
  output: O;
  model: string;
  mock: boolean;
  cacheHit: boolean;
  /** 实际调用 provider 的次数（含修复重试与传输重试）。 */
  attempts: number;
  repairAttempts: number;
  usage: TaskUsage;
  durationMs: number;
}

export interface RunOptions {
  signal?: AbortSignal;
  /** 跳过缓存（例如用户点「重新生成」）。 */
  bypassCache?: boolean;
}

/** 流式选项：onDelta 收到「当前累计正文快照」（不是增量片段），可直接 setState 渲染。 */
export interface StreamOptions extends RunOptions {
  onDelta: (textSnapshot: string) => void;
}

export interface LlmGateway {
  run<K extends LlmTaskId>(
    task: K,
    input: TaskContracts[K]['input'],
    options?: RunOptions,
  ): Promise<TaskResult<TaskContracts[K]['output']>>;
  /**
   * 流式生成（§7.2 T6/T8）：partial 只驱动显示，最终返回体仍是完整校验后的对象。
   * 仅对声明了 streamTextOf 的任务可用；修复重试轮次不再流式（避免把脏文本推给 UI）。
   */
  runStream<K extends LlmTaskId>(
    task: K,
    input: TaskContracts[K]['input'],
    options: StreamOptions,
  ): Promise<TaskResult<TaskContracts[K]['output']>>;
}

export interface LlmGatewayDeps {
  getSettings: () => Settings;
  cache: LlmCache;
  ledger: CostLedger;
  mockProvider: LlmProvider;
  aiSdkProviderFactory: (settings: Settings) => LlmProvider;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  now: () => number;
  /** 整个请求（含修复/传输重试与退避）的总期限，到点后不再发起或继续等待新的尝试。 */
  totalTimeoutMs?: number;
  /** 单次 provider 尝试期限。 */
  attemptTimeoutMs?: number;
}

const DEFAULT_ATTEMPT_TIMEOUT_MS = 60_000;
const DEFAULT_TOTAL_TIMEOUT_MS = 90_000;

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function extractStatus(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null) {
    const record = error as { statusCode?: unknown; status?: unknown };
    if (typeof record.statusCode === 'number') return record.statusCode;
    if (typeof record.status === 'number') return record.status;
  }
  return undefined;
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'APIConnectionTimeoutError');
}

function isAbortOrTimeout(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const names = new Set([error.name, error.constructor?.name ?? '']);
  return (
    names.has('AbortError') ||
    names.has('TimeoutError') ||
    names.has('APIUserAbortError') ||
    names.has('APIConnectionTimeoutError')
  );
}

/** 把「外部取消 / 内部 60s 超时 / SDK abort 类错误」统一成网关错误码。 */
function classifyAbort(
  error: unknown,
  signal: AbortSignal | undefined,
  outer: AbortSignal | undefined,
): 'aborted' | 'timeout' | null {
  // 外部取消永远优先：即使同时有一个 AbortSignal.timeout 的 TimeoutError，
  // 也不能把用户主动取消标成超时。
  if (outer?.aborted) return 'aborted';
  // 先判内部超时（TimeoutError）再判内部 signal（审计 MINOR-12）。
  if (isTimeoutError(error)) return 'timeout';
  if (signal?.aborted) return 'timeout';
  if (error instanceof Error && isAbortOrTimeout(error)) return 'aborted';
  return null;
}

function isRetryableTransportError(error: unknown): boolean {
  const status = extractStatus(error);
  if (status === undefined) return true; // 网络层错误
  return status >= 500 || status === 429;
}

function transportErrorCode(error: unknown): LlmErrorCode {
  const status = extractStatus(error);
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'network';
  return 'network';
}

function isNoObjectGenerated(error: unknown): boolean {
  if (NoObjectGeneratedError.isInstance(error)) return true;
  return error instanceof Error && error.name === 'AI_NoObjectGeneratedError';
}

function extractRawText(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'text' in error) {
    const text = (error as { text?: unknown }).text;
    if (typeof text === 'string') return text;
  }
  return '';
}

function extractIssue(error: unknown): string {
  const cause = (error as { cause?: unknown } | null)?.cause;
  if (cause instanceof Error && cause.message.length > 0) return cause.message;
  return errorMessage(error);
}

function combineSignals(outer: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(Math.max(1, timeoutMs));
  if (!outer) return timeout;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([outer, timeout]);
  // 老浏览器无 AbortSignal.any：手动合并，任意一方触发即取消。
  const controller = new AbortController();
  const forward = (): void => controller.abort();
  if (outer.aborted) controller.abort();
  else outer.addEventListener('abort', forward, { once: true });
  timeout.addEventListener('abort', forward, { once: true });
  return controller.signal;
}

function formatZodIssue(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : '(root)'}：${issue.message}`)
    .join('；')
    .slice(0, 500);
}

/**
 * 缓存内容键（OUTLINE §3.2）：T1 用方向 canonicalKey+depth、T6 用节点 canonicalKey、
 * T7/T8 用 termKey；其余任务不缓存，用稳定序列化兜底。
 */
function contentKeyOf(task: LlmTaskId, input: unknown): string {
  const record = input as Record<string, unknown>;
  switch (task) {
    case 'T1':
      // depth 与 maxDepth 都影响输出（§6.7 深度上限），必须入缓存键，否则撞键。
      // M10.4 换一批：refreshIndex 是本层批次序号，excludeLabels 是该序号下已看批次的确定性函数，
      // 两者都入键，否则「换一批」会命中旧缓存返回同一批；x=excludeLabels.length 是廉价护栏。
      return (
        canonicalKeyOf(String(record.direction ?? '')) +
        ':d' + String(record.depth ?? 0) +
        ':m' + String(record.maxDepth ?? 3) +
        ':r' + String(record.refreshIndex ?? 0) +
        // 整个排除集合必须入键：只记 length 会让同长度不同清单共享同一份缓存（错误命中）。
        ':x' + stableStringify([...((record.excludeLabels as string[] | undefined) ?? [])].sort())
      );
    case 'T6':
      // corrections / label / granularity / parentPath 都影响正文（§6.7 第 10 条），必须全入键
      return [
        String(record.canonicalKey ?? ''),
        'c' + stableStringify(record.corrections ?? []),
        'l' + String(record.label ?? ''),
        'g' + String(record.granularity ?? ''),
        'p' + stableStringify(record.parentPath ?? []),
        // userState(mastery/exposure) 进 T6 输入 → 影响输出，必须入键，否则标记掌握后命中旧缓存（审计 MAJOR-1）
        'u' + stableStringify(record.userState ?? null),
      ].join(':');
    case 'T7':
    case 'T8':
      // termKey 决定「讲哪个概念」，context 决定「在哪提到它」（同 termKey 不同上下文措辞不同），label 兜底
      return [
        String(record.termKey ?? ''),
        'x' + stableStringify(record.context ?? ''),
        'l' + String(record.label ?? ''),
      ].join(':');
    default:
      return stableStringify(input);
  }
}

function appendRepair(messages: ChatMessage[], assistantText: string, issue: string): void {
  messages.push({
    role: 'assistant',
    content: assistantText.length > 0 ? assistantText : '（模型未输出可用内容）',
  });
  messages.push({ role: 'user', content: buildRepairMessage(issue) });
}

/**
 * LLM 网关（OUTLINE §4.2 / §7.1）：
 * 输入 zod 校验 → 缓存 → AI SDK generateObject（schema 即 zod）→ 输出 zod + 跨字段校验
 * → 修复重试 ≤2 → 失败抛 LlmError；网络/5xx 重试 2 次；每次调用记账。
 */
export function createLlmGateway(overrides: Partial<LlmGatewayDeps> = {}): LlmGateway {
  const resolveSettings = overrides.getSettings ?? getSettings;
  const cache = overrides.cache ?? llmCache;
  const ledger = overrides.ledger ?? costLedger;
  const mockProvider = overrides.mockProvider ?? createMockProvider();
  const aiSdkProviderFactory = overrides.aiSdkProviderFactory ?? createAiSdkProvider;
  const sleep = overrides.sleep ?? defaultSleep;
  const now = overrides.now ?? (() => Date.now());
  const attemptTimeoutMs = Math.max(1, overrides.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS);
  const totalTimeoutMs = Math.max(1, overrides.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS);

  interface FlightListener {
    fn: (snapshot: string) => void;
  }
  interface Flight {
    controller: AbortController;
    waiters: number;
    listeners: Set<FlightListener>;
    latestSnapshot?: string;
    promise: Promise<TaskResult<unknown>>;
  }

  /** 只在同一个网关实例内合并；key 含任务、输入内容键、模型与是否绕缓存。 */
  const flights = new Map<string, Flight>();

  function flightKeyFor(task: LlmTaskId, input: unknown, options: RunOptions, stream: boolean): string | null {
    const parsed = TASK_SPECS[task].inputSchema.safeParse(input);
    if (!parsed.success) return null;
    const settings = resolveSettings();
    const model = settings.mockMode ? 'mock' : settings.model;
    return stableStringify([
      task,
      stream ? 'stream' : 'run',
      options.bypassCache === true ? 'bypass' : 'use-cache',
      settings.mockMode ? 'mock' : 'live',
      model,
      contentKeyOf(task, parsed.data),
    ]);
  }

  /**
   * 同一请求的并发调用只发起一次实际生成。每个调用方有自己的取消信号：
   * 取消一方只影响它自己的 Promise；最后一个等待者取消时才中止共享的 provider 请求。
   */
  function startShared<K extends LlmTaskId>(
    task: K,
    input: TaskContracts[K]['input'],
    options: RunOptions,
    onDelta?: (textSnapshot: string) => void,
    stream = false,
  ): Promise<TaskResult<TaskContracts[K]['output']>> {
    if (options.signal?.aborted) {
      return Promise.reject(new LlmError('aborted', task, 0, 'LLM 请求已取消或超时'));
    }
    const key = flightKeyFor(task, input, options, stream);
    if (key === null) return runCore(task, input, options, onDelta);
    let flight = flights.get(key);
    if (flight === undefined) {
      const controller = new AbortController();
      const listeners = new Set<FlightListener>();
      const created: Flight = {
        controller,
        waiters: 0,
        listeners,
        promise: Promise.resolve(undefined as unknown as TaskResult<unknown>),
      };
      const broadcast = (snapshot: string): void => {
        created.latestSnapshot = snapshot;
        for (const listener of [...listeners]) {
          try {
            listener.fn(snapshot);
          } catch {
            // 某个 UI 回调抛错，不应影响其他同一请求的等待者。
          }
        }
      };
      created.promise = runCore(
        task,
        input,
        { ...options, signal: controller.signal },
        onDelta === undefined ? undefined : broadcast,
      ) as Promise<TaskResult<unknown>>;
      const forget = (): void => {
        if (flights.get(key) === created) flights.delete(key);
      };
      created.promise.then(forget, forget);
      // 所有等待者都取消后可能没人再消费共享 Promise；避免 unhandled rejection。
      created.promise.catch(() => undefined);
      flights.set(key, created);
      flight = created;
    }
    const shared = flight;
    shared.waiters += 1;
    const listener: FlightListener | undefined = onDelta === undefined ? undefined : { fn: onDelta };
    if (listener !== undefined) {
      shared.listeners.add(listener);
      if (shared.latestSnapshot !== undefined) {
        try {
          listener.fn(shared.latestSnapshot);
        } catch {
          // 与广播一致：单个 UI 回调的错误被隔离。
        }
      }
    }
    return new Promise<TaskResult<TaskContracts[K]['output']>>((resolve, reject) => {
      let settled = false;
      const cleanup = (): void => {
        shared.waiters -= 1;
        if (listener !== undefined) shared.listeners.delete(listener);
        options.signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        if (shared.waiters === 0) {
          if (flights.get(key) === shared) flights.delete(key);
          shared.controller.abort(options.signal?.reason);
        }
        reject(new LlmError('aborted', task, 0, 'LLM 请求已取消或超时'));
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });
      shared.promise.then(
        (result) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(result as TaskResult<TaskContracts[K]['output']>);
        },
        (error: unknown) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error);
        },
      );
    });
  }

  /**
   * 网关主流程（run / runStream 共用）：onDelta 存在时首轮尝试走流式，
   * 修复重试轮次一律走一次性 complete（避免把未校验的脏文本继续推给 UI）。
   */
  async function runCore<K extends LlmTaskId>(
    task: K,
    input: TaskContracts[K]['input'],
    options: RunOptions,
    onDelta?: (textSnapshot: string) => void,
  ): Promise<TaskResult<TaskContracts[K]['output']>> {
    const settings = resolveSettings();
    const spec = TASK_SPECS[task];

    const inputCheck = spec.inputSchema.safeParse(input);
    if (!inputCheck.success) {
      throw new LlmError('invalid_input', task, 0, `任务 ${task} 输入不合法：${formatZodIssue(inputCheck.error)}`);
    }
    const validatedInput: unknown = inputCheck.data;
    const model = settings.mockMode ? 'mock' : settings.model;
    const provider = settings.mockMode ? mockProvider : aiSdkProviderFactory(settings);
    const contentKey = contentKeyOf(task, validatedInput);
    const cacheKey = buildCacheKey(task, contentKey, model);
    const startedAt = now();

    if (spec.cacheable && !options.bypassCache) {
      const cached = cache.get<unknown>(cacheKey);
      if (cached !== undefined) {
        const cachedCheck = spec.outputSchema.safeParse(cached);
        // 缓存不只信 Zod 外形：字数、排除清单、pass 自洽等跨字段契约也必须重验。
        // 旧实现命中后跳过 validateOutput，坏缓存会直接返回给调用方。
        const crossIssue = cachedCheck.success
          ? spec.validateOutput?.(validatedInput, cachedCheck.data)
          : null;
        if (cachedCheck.success && (crossIssue === undefined || crossIssue === null)) {
          const output = cachedCheck.data as TaskContracts[K]['output'];
          // 缓存命中也要把完整正文交给流式回调，UI 才不会停在骨架屏
          if (onDelta !== undefined && spec.streamTextOf !== undefined) {
            const snapshot = spec.streamTextOf(cachedCheck.data);
            if (snapshot !== undefined) onDelta(snapshot);
          }
          const durationMs = now() - startedAt;
          ledger.record({
            task,
            model,
            promptTokens: 0,
            completionTokens: 0,
            durationMs,
            cacheHit: true,
            mock: settings.mockMode,
            outcome: 'success',
          });
          return {
            task,
            output,
            model,
            mock: settings.mockMode,
            cacheHit: true,
            attempts: 0,
            repairAttempts: 0,
            usage: { promptTokens: 0, completionTokens: 0 },
            durationMs,
          };
        }
        // 缓存脏数据（schema 曾变更或跨字段契约不再成立）：失效后重新生成。
        cache.delete(cacheKey);
      }
    }

    const messages: ChatMessage[] = buildMessages(task, validatedInput);
    const schema = spec.generationSchema ?? spec.outputSchema;
    let attempts = 0;
    let repairAttempts = 0;
    let transportRetries = 0;
    let promptTokens = 0;
    let completionTokens = 0;
    let lastRaw = '';
    let ledgered = false;

    const finish = (output: unknown, responseModel: string): TaskResult<TaskContracts[K]['output']> => {
      const durationMs = now() - startedAt;
      ledgered = true;
      ledger.record({
        task,
        model,
        promptTokens,
        completionTokens,
        durationMs,
        cacheHit: false,
        mock: settings.mockMode,
        outcome: 'success',
      });
      return {
        task,
        output: output as TaskContracts[K]['output'],
        model: responseModel,
        mock: settings.mockMode,
        cacheHit: false,
        attempts,
        repairAttempts,
        usage: { promptTokens, completionTokens },
        durationMs,
      };
    };

    // 总期限覆盖所有尝试、修复与退避；单次尝试还有自己的 60s 上限。
    const lifetimeSignal = combineSignals(options.signal, totalTimeoutMs);
    try {
    for (;;) {
      attempts += 1;
      if (options.signal?.aborted) {
        throw new LlmError('aborted', task, attempts, 'LLM 请求已取消或超时');
      }
      if (lifetimeSignal.aborted) {
        throw new LlmError('timeout', task, attempts, 'LLM 请求已取消或超时');
      }
      const signal = combineSignals(lifetimeSignal, attemptTimeoutMs);
      let response;
      // 只有首轮、且调用方要流式、且任务声明了正文提取器时才走流
      const streamFirstAttempt =
        onDelta !== undefined && attempts === 1 && provider.completeStream !== undefined && spec.streamTextOf !== undefined;
      try {
        if (streamFirstAttempt && provider.completeStream !== undefined) {
          const streamed = await provider.completeStream({
            task,
            input: validatedInput,
            messages,
            temperature: spec.temperature,
            schema,
            signal,
          });
          try {
            for await (const partial of streamed.partials) {
              const snapshot = spec.streamTextOf?.(partial);
              if (snapshot !== undefined) onDelta(snapshot);
            }
          } catch (streamError) {
            // 流读失败不单独判死：response 若也失败会由下面的 catch 统一分类
            void streamError;
          }
          response = await streamed.response;
        } else {
          response = await provider.complete({
            task,
            input: validatedInput,
            messages,
            temperature: spec.temperature,
            schema,
            signal,
          });
        }
      } catch (error) {
        const abortCode = classifyAbort(error, signal, options.signal);
        if (abortCode !== null) {
          throw new LlmError(abortCode, task, attempts, 'LLM 请求已取消或超时', { cause: error });
        }
        if (isNoObjectGenerated(error)) {
          const rawText = extractRawText(error);
          if (repairAttempts < REPAIR_RETRY_LIMIT) {
            repairAttempts += 1;
            lastRaw = rawText;
            appendRepair(messages, rawText, extractIssue(error));
            continue;
          }
          throw new LlmError(
            'invalid_output',
            task,
            attempts,
            `任务 ${task} 输出经 ${REPAIR_RETRY_LIMIT} 次修复仍不符合 schema：${extractIssue(error)}`,
            { lastRaw: rawText, cause: error },
          );
        }
        if (isRetryableTransportError(error) && transportRetries < TRANSPORT_RETRY_LIMIT) {
          transportRetries += 1;
          try {
            await sleep(RETRY_BASE_DELAY_MS * 2 ** (transportRetries - 1), lifetimeSignal);
          } catch (sleepError) {
            const sleepAbortCode = classifyAbort(sleepError, lifetimeSignal, options.signal) ??
              (options.signal?.aborted ? 'aborted' : lifetimeSignal.aborted ? 'timeout' : null);
            if (sleepAbortCode !== null) {
              throw new LlmError(sleepAbortCode, task, attempts, 'LLM 请求已取消或超时', { cause: sleepError });
            }
            throw sleepError;
          }
          continue;
        }
        throw new LlmError(
          transportErrorCode(error),
          task,
          attempts,
          `LLM 调用失败（${task}）：${errorMessage(error)}`,
          { cause: error },
        );
      }

      // Provider 可能无视 signal。它在超时/取消后才返回的成功响应绝不能写入缓存或返回。
      if (options.signal?.aborted) {
        throw new LlmError('aborted', task, attempts, 'LLM 请求已取消或超时');
      }
      if (signal.aborted) {
        throw new LlmError('timeout', task, attempts, 'LLM 请求已取消或超时');
      }

      promptTokens += response.promptTokens;
      completionTokens += response.completionTokens;
      lastRaw = response.rawText;

      const outputCheck = spec.outputSchema.safeParse(response.object);
      if (!outputCheck.success) {
        if (repairAttempts < REPAIR_RETRY_LIMIT) {
          repairAttempts += 1;
          appendRepair(messages, response.rawText, formatZodIssue(outputCheck.error));
          continue;
        }
        throw new LlmError(
          'invalid_output',
          task,
          attempts,
          `任务 ${task} 输出经 ${REPAIR_RETRY_LIMIT} 次修复仍不符合 schema：${formatZodIssue(outputCheck.error)}`,
          { lastRaw },
        );
      }

      // 跨字段契约（quote 原文子串 / 排除历史候选 / 字数 / pass 自洽 …）
      const crossIssue = spec.validateOutput?.(validatedInput, outputCheck.data);
      if (crossIssue !== undefined && crossIssue !== null) {
        if (repairAttempts < REPAIR_RETRY_LIMIT) {
          repairAttempts += 1;
          appendRepair(messages, response.rawText, crossIssue);
          continue;
        }
        throw new LlmError(
          'invalid_output',
          task,
          attempts,
          `任务 ${task} 输出经 ${REPAIR_RETRY_LIMIT} 次修复仍违反契约：${crossIssue}`,
          { lastRaw },
        );
      }

      if (spec.cacheable && !settings.mockMode) cache.set(cacheKey, outputCheck.data);

      return finish(outputCheck.data, response.model);
    }
    } catch (error) {
      if (!ledgered) {
        ledgered = true;
        const errorCode = error instanceof LlmError ? error.code : 'unknown';
        ledger.record({
          task,
          model,
          promptTokens,
          completionTokens,
          durationMs: now() - startedAt,
          cacheHit: false,
          mock: settings.mockMode,
          outcome: errorCode === 'aborted' ? 'aborted' : 'error',
          errorCode,
        });
      }
      throw error;
    }
  }

  async function run<K extends LlmTaskId>(
    task: K,
    input: TaskContracts[K]['input'],
    options: RunOptions = {},
  ): Promise<TaskResult<TaskContracts[K]['output']>> {
    return startShared(task, input, options);
  }

  async function runStream<K extends LlmTaskId>(
    task: K,
    input: TaskContracts[K]['input'],
    options: StreamOptions,
  ): Promise<TaskResult<TaskContracts[K]['output']>> {
    if (TASK_SPECS[task].streamTextOf === undefined) {
      throw new LlmError('invalid_input', task, 0, `任务 ${task} 不支持流式生成`);
    }
    return startShared(task, input, options, options.onDelta, true);
  }

  return { run, runStream };
}

/** 默认单例：读 settingsStore 的实时设置。 */
export const llmGateway = createLlmGateway();
