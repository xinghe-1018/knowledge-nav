/**
 * 随身问答窗（M9，OUTLINE-NEXT §4.1 / §4.5 / §4.7）。
 *
 * 复用 M8.1 的 FloatingWindow（非模态、可拖、Esc 只关最上层、不压栈），不另写浮窗：
 * - 空态：一句「问我关于这一页的任何问题」+ 两个示例 chip；
 * - 流式：逐字快照 + 光标 + 标题栏 loader + 「停止」；最小化后悬浮球上有呼吸点；
 * - 错误：message + 重试 + 「检查模型设置」深链，不清空已有回答；
 * - 完成：MarkdownView（术语/关键词胶囊可点）+ 建议 chip（点击即提问）+ 复制单条；
 * - 「引用当前页 / 引用选中」把上下文固定到下一问；清空要二次确认。
 *
 * 窄屏（<640px）：贴底、近似全宽（高度 70vh），球缩到 48px（见 AssistantBall）。
 * z-index 45（§5.2）；悬浮球 44 在它下面。
 *
 * Phase 1：回答来自 assistantStore 的 mock 回答器，只为把四态跑通；
 * Phase 2 由 setAssistantResponder 接真实 T12（契约见 OUTLINE-NEXT §4.3）。
 */
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FloatingWindow } from '@/components/floating/FloatingWindow';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { Icon } from '@/components/ui/Icon';
import { MarkdownView } from '@/components/ui/MarkdownView';
import { ErrorState } from '@/components/ui/StateViews';
import { captureAssistantContext, type AssistantContext } from '@/services/assistant/context';
import { toggleKeywordBookmark } from '@/services/bookmarks';
import { openKeyword } from '@/services/keywordNav';
import { useAssistantStore, type AssistantMessage } from '@/stores/assistantStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { MOTION, usePresence } from '@/lib/motion';

const WINDOW_WIDTH = 420;
const WINDOW_HEIGHT = 560;
const NARROW_BREAKPOINT = 640;
const VIEWPORT_MARGIN = 24;
const EDGE_MARGIN = 8;
const CLEAR_CONFIRM_MS = 3000;
const COPY_FEEDBACK_MS = 1500;

interface WindowGeometry {
  width: number;
  height: number;
  rect: { x: number; y: number };
}

/** 打开时的初始位置：宽屏贴右下（避开悬浮球），窄屏贴底近似全宽。 */
function readGeometry(): WindowGeometry {
  if (typeof window === 'undefined') {
    return { width: WINDOW_WIDTH, height: WINDOW_HEIGHT, rect: { x: VIEWPORT_MARGIN, y: VIEWPORT_MARGIN } };
  }
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  if (viewportWidth < NARROW_BREAKPOINT) {
    const width = Math.max(280, viewportWidth - EDGE_MARGIN * 2);
    const height = Math.min(WINDOW_HEIGHT, Math.max(320, Math.round(viewportHeight * 0.7)));
    return { width, height, rect: { x: EDGE_MARGIN, y: Math.max(EDGE_MARGIN, viewportHeight - height - EDGE_MARGIN) } };
  }
  const width = Math.min(WINDOW_WIDTH, viewportWidth - EDGE_MARGIN * 2);
  const height = Math.min(WINDOW_HEIGHT, viewportHeight - EDGE_MARGIN * 2);
  return {
    width,
    height,
    rect: {
      x: Math.max(EDGE_MARGIN, viewportWidth - width - VIEWPORT_MARGIN),
      y: Math.max(EDGE_MARGIN, viewportHeight - height - VIEWPORT_MARGIN),
    },
  };
}

interface QuotedContext {
  context: AssistantContext;
  label: string;
}

export function AssistantWindow() {
  const navigate = useNavigate();
  const open = useAssistantStore((state) => state.open);
  const busy = useAssistantStore((state) => state.busy);
  const messages = useAssistantStore((state) => state.messages);
  const ask = useAssistantStore((state) => state.ask);
  const stop = useAssistantStore((state) => state.stop);
  const retry = useAssistantStore((state) => state.retry);
  const clear = useAssistantStore((state) => state.clear);
  const setOpen = useAssistantStore((state) => state.setOpen);
  const mockMode = useSettingsStore((state) => state.mockMode);

  const [geometry] = useState<WindowGeometry>(readGeometry);
  const [draft, setDraft] = useState('');
  const [quoted, setQuoted] = useState<QuotedContext | null>(null);
  const [notice, setNotice] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [copiedId, setCopiedId] = useState<string | undefined>(undefined);
  const [hasSelection, setHasSelection] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const presence = usePresence(open);
  const [arrivingIds, setArrivingIds] = useState<Set<string>>(() => new Set());
  const knownMessageIds = useRef<Set<string>>(new Set(messages.map((message) => message.id)));
  const arrivalTimer = useRef<number | null>(null);

  // 只给新到达的一条消息播放入场；重开窗口、重渲染和流式续写都不重复播。
  useEffect(() => {
    const fresh = messages.filter((message) => !knownMessageIds.current.has(message.id)).map((message) => message.id);
    knownMessageIds.current = new Set(messages.map((message) => message.id));
    if (fresh.length === 0) return;
    setArrivingIds(new Set(fresh));
    if (arrivalTimer.current !== null) window.clearTimeout(arrivalTimer.current);
    arrivalTimer.current = window.setTimeout(() => {
      setArrivingIds(new Set());
      arrivalTimer.current = null;
    }, MOTION.slow + 40);
  }, [messages]);

  useEffect(() => () => {
    if (arrivalTimer.current !== null) window.clearTimeout(arrivalTimer.current);
  }, []);

  const lastMessage = messages[messages.length - 1];
  const lastTextLength = lastMessage?.text.length ?? 0;

  // 打开时把焦点给输入框（FloatingWindow 会先把焦点给关闭按钮，用 0ms 让位）。
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [open]);

  // 新消息 / 流式文字增长时把列表滚到底部。
  useEffect(() => {
    const list = listRef.current;
    if (list === null) return;
    list.scrollTop = list.scrollHeight;
  }, [open, messages.length, lastTextLength]);

  // 「引用选中」需要知道当前是否有选区（选中事件不冒泡，用 selectionchange 兜）。
  useEffect(() => {
    if (!open) return;
    const updateSelection = (): void => {
      const text = typeof window === 'undefined' ? '' : (window.getSelection()?.toString() ?? '');
      setHasSelection(text.trim().length > 0);
    };
    updateSelection();
    document.addEventListener('selectionchange', updateSelection);
    return () => document.removeEventListener('selectionchange', updateSelection);
  }, [open]);

  // 清空二次确认 3 秒后自动复位，避免按钮一直停在「确认清空」。
  useEffect(() => {
    if (!confirmClear) return;
    const timer = setTimeout(() => setConfirmClear(false), CLEAR_CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [confirmClear]);

  // 复制回执 1.5 秒后复位。
  useEffect(() => {
    if (copiedId === undefined) return;
    const timer = setTimeout(() => setCopiedId(undefined), COPY_FEEDBACK_MS);
    return () => clearTimeout(timer);
  }, [copiedId]);

  const modelLabel = useMemo(() => {
    const model = [...messages].reverse().find((message) => message.role === 'assistant' && message.model !== undefined)?.model;
    if (model !== undefined) return model;
    return mockMode ? 'mock 占位' : '随身问答';
  }, [messages, mockMode]);

  if (!presence.mounted) return null;

  /**
   * 关窗 = 收起（对话与草稿都留在 store 里，Alt+Q / 悬浮球随时再打开）。
   * m11613 图四：原来又传 onMinimize={handleClose}，两个按钮做的是同一件事，去掉 ↓ 只留 ×。
   */
  const handleClose = (): void => setOpen(false);

  const submit = (): void => {
    const question = draft.trim();
    if (question.length === 0 || busy) return;
    const context = quoted?.context;
    setDraft('');
    setQuoted(null);
    setNotice('');
    void ask(question, context);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  };

  const quoteCurrent = (): void => {
    const context = captureAssistantContext();
    const label = context.nodeLabel ?? context.termKey ?? '这一页';
    setQuoted({ context, label: '当前页 · ' + label });
    setNotice('已固定当前页上下文，下一条提问会带上它。');
  };

  const quoteSelection = (): void => {
    const text = typeof window === 'undefined' ? '' : (window.getSelection()?.toString() ?? '');
    if (text.trim().length === 0) {
      setNotice('先在页面里选中一段文字，再点「引用选中」。');
      return;
    }
    const context = captureAssistantContext({ excerpt: text });
    setQuoted({ context, label: '选中文字 · ' + (context.excerpt ?? '').slice(0, 18) + '…' });
    setNotice('已固定选中文字，下一条提问会带上它。');
  };

  const handleClear = (): void => {
    if (messages.length === 0) return;
    if (!confirmClear) {
      setConfirmClear(true);
      setNotice('再点一次「确认清空」就清掉全部问答记录（不影响学习数据）。');
      return;
    }
    clear();
    setConfirmClear(false);
    setNotice('已清空问答记录。');
  };

  const copyMessage = async (message: AssistantMessage): Promise<void> => {
    try {
      await navigator.clipboard.writeText(message.text);
      setCopiedId(message.id);
      setNotice('已复制这条回答。');
    } catch {
      setNotice('复制失败：浏览器不允许访问剪贴板，可以手动选中文字复制。');
    }
  };

  const handleKeyword = async (
    message: AssistantMessage,
    key: string,
    displayText?: string,
  ): Promise<void> => {
    try {
      const result = await openKeyword({
        key,
        ...(displayText === undefined ? {} : { displayText }),
        ...(message.nodeId === undefined ? {} : { parentNodeId: message.nodeId }),
      });
      navigate('/node/' + encodeURIComponent(result.nodeId));
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : String(caught));
    }
  };

  const handleKeywordBookmark = (key: string, displayText?: string): void => {
    const label = displayText ?? key;
    const result = toggleKeywordBookmark(key, displayText);
    setNotice(result.added ? '已收藏「' + label + '」。' : '已取消收藏「' + label + '」。');
  };

  const announcer = busy
    ? '正在回答…'
    : lastMessage?.status === 'error'
      ? '回答失败，可以重试。'
      : lastMessage?.status === 'done'
        ? '回答完成。'
        : '';

  const footer = (
    <div className="space-y-2">
      {quoted !== null ? (
        <div className="anim-rise flex items-center gap-2 rounded-full bg-accent-soft px-3 py-1 text-[11px] text-accent-hover">
          <Icon name="link" size={12} />
          <span className="min-w-0 flex-1 truncate">已引用：{quoted.label}</span>
          <button
            type="button"
            aria-label="取消引用"
            onClick={() => {
              setQuoted(null);
              setNotice('已取消引用。');
            }}
            className="rounded-full p-0.5 pressable hover:bg-surface"
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      ) : null}
      {notice.length > 0 ? (
        <p key={notice} role="status" className="anim-fade px-1 text-[11px] leading-snug text-muted">
          {notice}
        </p>
      ) : null}
      <div className="flex items-end gap-2">
        <textarea
          ref={inputRef}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={handleKeyDown}
          rows={2}
          aria-label="向学习助手提问"
          placeholder="问这一页的任何问题（Enter 发送，Shift+Enter 换行）"
          className="max-h-24 min-h-9 flex-1 resize-none rounded-lg border border-line bg-surface px-3 py-2 text-[13px] leading-relaxed text-ink placeholder:text-muted focus:border-accent-line focus:outline-none"
        />
        {busy ? (
          <Button size="sm" variant="secondary" icon={<Icon name="x" size={13} />} onClick={stop}>
            停止
          </Button>
        ) : (
          <Button size="sm" variant="primary" onClick={submit} disabled={draft.trim().length === 0}>
            发送
          </Button>
        )}
      </div>
      <div className="flex items-center gap-1">
        <Button size="sm" variant="ghost" icon={<Icon name="bookmark" size={13} />} onClick={quoteCurrent}>
          引用当前页
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon={<Icon name="scroll" size={13} />}
          onClick={quoteSelection}
          disabled={!hasSelection}
        >
          引用选中
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon={<Icon name="trash" size={13} />}
          onClick={handleClear}
          disabled={messages.length === 0}
          className="ml-auto"
        >
          {confirmClear ? '确认清空' : '清空'}
        </Button>
      </div>
    </div>
  );

  return (
    <FloatingWindow
      title="学习助手"
      subtitle={busy ? '正在回答…' : '随身问答 · ' + modelLabel}
      icon="message"
      onClose={handleClose}
      closing={presence.closing}
      initialRect={geometry.rect}
      width={geometry.width}
      height={geometry.height}
      sizeKey="assistant"
      busy={busy}
      footer={footer}
    >
      <div aria-live="polite" role="status" className="sr-only">
        {announcer}
      </div>
      <div ref={listRef} className="space-y-3">
        {messages.length === 0 ? (
          <div className="rounded-lg border border-dashed border-line-strong bg-surface/60 px-4 py-6 text-center">
            <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-sunken text-muted">
              <Icon name="message" size={20} />
            </span>
            <p className="mt-2 text-sm font-medium text-ink">问我关于这一页的任何问题</p>
            <div className="mt-3 flex flex-wrap justify-center gap-1.5">
              <Chip onClick={() => void ask('用一句话解释这一页的核心概念。')}>这一页在讲什么</Chip>
              <Chip onClick={() => void ask('给我一个最小可验证的例子。')}>举个例子</Chip>
            </div>
            {mockMode ? (
              <p className="mt-2 text-[11px] text-muted">mock 模式：回答是占位内容，不联网。</p>
            ) : null}
          </div>
        ) : (
          messages.map((message) =>
            message.role === 'user' ? (
              <div key={message.id} className={(arrivingIds.has(message.id) ? 'anim-rise ' : '') + 'flex justify-end'}>
                <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm bg-accent-soft px-3 py-2 text-[13px] leading-relaxed text-ink">
                  {message.text}
                </div>
              </div>
            ) : (
              <div key={message.id} className={(arrivingIds.has(message.id) ? 'anim-rise ' : '') + 'flex flex-col gap-1.5'}>
                <div className="rounded-2xl rounded-bl-sm border border-line bg-surface px-3 py-2">
                  {message.status === 'streaming' ? (
                    message.text.length === 0 ? (
                      <p className="flex items-center gap-2 py-0.5 text-[12px] text-muted">
                        <Icon name="loader" size={14} className="animate-spin text-accent" />
                        正在翻这一页…
                      </p>
                    ) : (
                      <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink">
                        {message.text}
                        <span aria-hidden="true" className="ml-0.5 inline-block h-3 w-1 animate-pulse-soft rounded-sm bg-accent align-[-2px]" />
                      </p>
                    )
                  ) : message.status === 'error' ? (
                    <ErrorState
                      title="助手没有回答成功"
                      description={message.error ?? '未知错误'}
                      onRetry={() => {
                        void retry(message.id);
                      }}
                      extra={
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<Icon name="settings" size={13} />}
                          onClick={() => navigate('/settings')}
                        >
                          检查模型设置
                        </Button>
                      }
                    />
                  ) : (
                    <MarkdownView
                      content={message.text}
                      className="text-[13px]"
                      onTermClick={(key) => navigate('/term/' + encodeURIComponent(key))}
                      onKwClick={(key, displayText) => {
                        void handleKeyword(message, key, displayText);
                      }}
                      onKwBookmark={handleKeywordBookmark}
                      {...(message.nodeId === undefined ? {} : { parentNodeId: message.nodeId })}
                    />
                  )}
                  {message.disputed === true ? (
                    <div className="mt-2">
                      <Badge tone="warning" icon={<Icon name="alert" size={11} />}>
                        这条回答有争议，请对照原文核实
                      </Badge>
                    </div>
                  ) : null}
                </div>
                {message.status === 'done' && message.text.trim().length > 0 ? (
                  <div className="flex items-center gap-2 pl-1">
                    <button
                      type="button"
                      onClick={() => {
                        void copyMessage(message);
                      }}
                      className="rounded-full px-2 py-0.5 text-[11px] text-muted pressable hover:bg-sunken hover:text-ink"
                    >
                      {copiedId === message.id ? '已复制' : '复制'}
                    </button>
                    {message.model !== undefined ? <span className="text-[11px] text-muted">{message.model}</span> : null}
                    {message.usedContext === true ? <span className="text-[11px] text-muted">引用了本页</span> : null}
                  </div>
                ) : null}
                {message.status === 'done' && (message.suggestions ?? []).length > 0 ? (
                  <div className="flex flex-wrap gap-1.5 pl-1">
                    {(message.suggestions ?? []).map((suggestion) => (
                      <Chip
                        key={suggestion}
                        onClick={() => {
                          if (!busy) void ask(suggestion);
                        }}
                      >
                        {suggestion}
                      </Chip>
                    ))}
                  </div>
                ) : null}
              </div>
            ),
          )
        )}
      </div>
    </FloatingWindow>
  );
}
