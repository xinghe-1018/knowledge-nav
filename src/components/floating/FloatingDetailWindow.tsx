import { useEffect, useRef, useState } from 'react';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { MarkdownView } from '../ui/MarkdownView';
import { Skeleton } from '../ui/Skeleton';
import { FloatingWindow } from './FloatingWindow';
import { loadTermBrief, loadTermDetail, peekTermBrief } from '@/services/termLookup';
import { ensureNodeContent } from '@/services/nodeContent';
import { toggleKeywordBookmark } from '@/services/bookmarks';
import { useBookmarkStore } from '@/stores/bookmarkStore';
import { useCognitionStore } from '@/stores/cognitionStore';
import type { NodeContent } from '@/types';
import { createStreamRenderScheduler, type StreamRenderScheduler } from '@/lib/streamRenderScheduler';
import { MOTION, useReducedMotion } from '@/lib/motion';

/**
 * 悬浮详细窗（M8.1，OUTLINE-NEXT §4）：右键术语/知识点就地看内容，**不导航、不压栈**。
 * - 术语：T7 简介 / T8 详解两个 tab（m11613 图三：点开的术语统一成悬浮窗，简介与详解都在窗内，
 *   「在新页打开」保留原来「详细」压栈进 /term 的能力，见 H9）；
 * - 知识点走 T6（ensureNodeContent：命中节点上已有内容就不烧 token；没有则流式生成）；
 * - 窗内正文里的胶囊仍可点：术语 → 再开一个术语窗；关键词 → 再开一个知识点窗（受 3 个上限约束）。
 */

export type TermTab = 'brief' | 'detail';

export type FloatingDetailSpec =
  | { kind: 'term'; termKey: string; label: string; context: string; tab?: TermTab }
  | { kind: 'concept'; nodeId: string; label: string };

export interface FloatingDetailWindowProps {
  spec: FloatingDetailSpec;
  /** 同层多个窗按打开顺序 +1（45/46/47），最多 3 个。 */
  stackIndex: number;
  onClose: () => void;
  /** 「在新页打开」：页面负责压栈 + 导航。 */
  onOpenPage: (spec: FloatingDetailSpec) => void;
  /** 窗内点术语胶囊 → 再开一个术语窗。 */
  onOpenTerm: (termKey: string, context: string) => void;
  /** 窗内点关键词胶囊 → 再开一个知识点窗（参数是 canonicalKey，页面自己解析/建点）。 */
  onOpenConcept: (canonicalKey: string, label: string) => void;
}

export function FloatingDetailWindow({
  spec,
  stackIndex,
  onClose,
  onOpenPage,
  onOpenTerm,
  onOpenConcept,
}: FloatingDetailWindowProps) {
  const nodes = useCognitionStore((state) => state.nodes);
  const bookmarks = useBookmarkStore((state) => state.bookmarks);
  /** 术语：简介（T7）状态。 */
  const [brief, setBrief] = useState<string | null>(() => (spec.kind === 'term' ? peekTermBrief(spec.termKey) ?? null : null));
  const [briefLoading, setBriefLoading] = useState(false);
  const [briefError, setBriefError] = useState<string | null>(null);
  const [briefAttempt, setBriefAttempt] = useState(0);
  /** 术语详解 / 知识点正文状态。 */
  const [content, setContent] = useState<NodeContent | null>(null);
  const [stream, setStream] = useState('');
  // 正文流式回调可能每 token 一次；MarkdownView 只按累计快照节流重解析。
  const streamRenderRef = useRef<StreamRenderScheduler | null>(null);
  if (streamRenderRef.current === null) streamRenderRef.current = createStreamRenderScheduler(setStream);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const reducedMotion = useReducedMotion();
  const [closing, setClosing] = useState(false);
  const closeTimer = useRef<number | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  useEffect(() => () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
  }, []);
  const requestClose = () => {
    if (closing) return;
    if (reducedMotion) {
      onClose();
      return;
    }
    setClosing(true);
    closeTimer.current = window.setTimeout(() => onCloseRef.current(), MOTION.exit);
  };
  const alive = useRef(true);
  // 用稳定的 key 做依赖：spec 是每次渲染新建的对象，直接进 deps 会无限重载
  const specKey = spec.kind === 'term' ? 'term:' + spec.termKey + ':' + spec.context : 'node:' + spec.nodeId;
  /** 打开时想看的 tab：点胶囊看简介、右键「悬浮详细」看详解。 */
  const requestedTab: TermTab = spec.kind === 'term' ? spec.tab ?? 'detail' : 'detail';
  const [tab, setTab] = useState<TermTab>(requestedTab);
  const tabRefs = useRef<Record<TermTab, HTMLButtonElement | null>>({ brief: null, detail: null });
  /** 两路内容各自「这一份已经请求过」的标记，切 tab 回来不重复烧 token。 */
  const briefLoadedRef = useRef<string | null>(null);
  const detailLoadedRef = useRef<string | null>(null);

  const title = spec.kind === 'term' ? spec.label || spec.termKey : spec.label;
  const canonicalKey = spec.kind === 'term' ? spec.termKey : (nodes[spec.nodeId]?.canonicalKey ?? spec.label);
  const bookmarked = bookmarks.some((item) => item.canonicalKey === canonicalKey);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      streamRenderRef.current?.cancel();
    };
  }, []);

  // 换目标：tab 回到来源指定值，两路内容清空（否则上一个术语的正文会闪一下）
  useEffect(() => {
    setTab(requestedTab);
    setContent(null);
    streamRenderRef.current?.cancel();
    setStream('');
    setError(null);
    setLoading(true);
    detailLoadedRef.current = null;
    setBrief(spec.kind === 'term' ? peekTermBrief(spec.termKey) ?? null : null);
    setBriefError(null);
    setBriefLoading(false);
    briefLoadedRef.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- spec 用 specKey/requestedTab 表达变化
  }, [specKey, requestedTab]);

  // 简介：秒开内存里那一份；没有才请求 T7（进窗默认 tab 是简介，必须先有内容）
  useEffect(() => {
    if (spec.kind !== 'term' || tab !== 'brief') return;
    const key = specKey + '#brief#' + briefAttempt;
    if (briefLoadedRef.current === key) return;
    briefLoadedRef.current = key;
    if (briefAttempt === 0 && brief !== null) return; // 已经由 peekTermBrief / 上次加载填好
    let cancelled = false;
    const controller = new AbortController();
    setBriefLoading(true);
    setBriefError(null);
    loadTermBrief({ termKey: spec.termKey, label: title || spec.termKey, context: spec.context }, { signal: controller.signal })
      .then((result) => {
        if (cancelled) return;
        setBrief(result.brief);
        setBriefLoading(false);
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setBriefError(caught instanceof Error ? caught.message : String(caught));
        setBriefLoading(false);
      });
    return () => { cancelled = true; controller.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- brief 只用于判断「已有内容」
  }, [specKey, tab, briefAttempt]);

  // 详解 / 知识点正文：concept 总是要；term 只在切到详解 tab 时才请求 T8（不白烧 token）
  useEffect(() => {
    if (spec.kind === 'term' && tab !== 'detail') return;
    const key = specKey + '#detail#' + attempt;
    if (detailLoadedRef.current === key) return;
    detailLoadedRef.current = key;
    let cancelled = false;
    const controller = new AbortController();
    streamRenderRef.current?.cancel();
    setLoading(true);
    setError(null);
    setStream('');
    const fail = (caught: unknown) => {
      if (cancelled) return;
      streamRenderRef.current?.cancel();
      setError(caught instanceof Error ? caught.message : String(caught));
      setLoading(false);
    };
    if (spec.kind === 'term') {
      loadTermDetail({ termKey: spec.termKey, label: title || spec.termKey, context: spec.context }, { signal: controller.signal })
        .then((result) => {
          if (cancelled) return;
          streamRenderRef.current?.cancel();
          setContent(result);
          setLoading(false);
        })
        .catch(fail);
    } else {
      ensureNodeContent(spec.nodeId, {
        signal: controller.signal,
        onDelta: (snapshot) => { if (!cancelled) streamRenderRef.current?.schedule(snapshot); },
      })
        .then((result) => {
          if (cancelled) return;
          streamRenderRef.current?.cancel();
          setContent(result.content);
          setLoading(false);
        })
        .catch(fail);
    }
    return () => {
      cancelled = true;
      controller.abort();
      streamRenderRef.current?.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- spec 用 specKey 表达变化
  }, [specKey, tab, attempt]);

  const retry = () => setAttempt((value) => value + 1);
  const retryBrief = () => setBriefAttempt((value) => value + 1);
  const markdown = content?.markdown ?? stream;
  const showStream = loading && stream.length > 0;
  const busy = spec.kind === 'term' && tab === 'brief' ? briefLoading : loading;

  const tabBar = spec.kind === 'term' ? (
    <div
      role="tablist"
      aria-label="术语内容"
      className="flex gap-1 rounded-full bg-sunken p-1"
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const next: TermTab = tab === 'brief' ? 'detail' : 'brief';
        setTab(next);
        tabRefs.current[next]?.focus();
      }}
    >
      {(['brief', 'detail'] as const).map((value) => (
        <button
          key={value}
          ref={(element) => { tabRefs.current[value] = element; }}
          type="button"
          role="tab"
          aria-selected={tab === value}
          tabIndex={tab === value ? 0 : -1}
          onClick={() => setTab(value)}
          className={[
            'flex-1 rounded-full px-3 py-1 text-xs transition-colors',
            tab === value ? 'bg-surface font-medium text-ink shadow-sm' : 'text-muted hover:text-ink',
          ].join(' ')}
        >
          {value === 'brief' ? '简介' : '详解'}
        </button>
      ))}
    </div>
  ) : null;

  const briefBody = briefError !== null ? (
    <div className="space-y-2">
      <p className="text-sm text-danger">{briefError}</p>
      <Button size="sm" variant="ghost" icon={<Icon name="refresh" size={14} />} onClick={retryBrief}>重试</Button>
    </div>
  ) : briefLoading && brief === null ? (
    <div className="space-y-2">
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-5/6" />
    </div>
  ) : brief === null ? (
    <p className="text-sm text-muted">暂无简介</p>
  ) : (
    <p className="whitespace-pre-wrap text-sm leading-7 text-ink">{brief}</p>
  );

  const detailBody = error !== null ? (
    <div className="space-y-2">
      <p className="text-sm text-danger">{error}</p>
      <Button size="sm" variant="ghost" icon={<Icon name="refresh" size={14} />} onClick={retry}>重试</Button>
    </div>
  ) : showStream ? (
    <MarkdownView
      content={stream}
      onTermClick={(termKey) => onOpenTerm(termKey, title)}
      onKwClick={(key, display) => onOpenConcept(key, display ?? key)}
    />
  ) : loading ? (
    <div className="space-y-2">
      <Skeleton className="h-5 w-2/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-5/6" />
      <Skeleton className="h-4 w-4/6" />
    </div>
  ) : content === null ? (
    <p className="text-sm text-muted">暂无内容</p>
  ) : (
    <MarkdownView
      content={markdown}
      onTermClick={(termKey) => onOpenTerm(termKey, title)}
      onKwClick={(key, display) => onOpenConcept(key, display ?? key)}
    />
  );

  return (
    <FloatingWindow
      title={title}
      subtitle={spec.kind === 'term' ? (tab === 'brief' ? '术语 · 简介 · T7' : '术语 · 详解 · T8') : '知识点 · T6'}
      icon={spec.kind === 'term' ? 'bookmark' : 'network'}
      ariaLabel={spec.kind === 'term' ? '术语：' + title : title}
      sizeKey="detail"
      zIndex={45 + (stackIndex % 3)}
      onClose={requestClose}
      closing={closing}
      busy={busy}
      headerExtra={tabBar}
      footer={
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            icon={<Icon name="external" size={14} />}
            onClick={() => onOpenPage(spec)}
          >
            在新页打开
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<Icon name={bookmarked ? 'bookmark-check' : 'bookmark-plus'} size={14} />}
            onClick={() => toggleKeywordBookmark(canonicalKey, title)}
          >
            {bookmarked ? '已收藏' : '收藏'}
          </Button>
          <Button size="sm" variant="ghost" onClick={requestClose}>关闭</Button>
        </div>
      }
    >
      <div key={specKey + ':' + tab} className="kn-crossfade" role={spec.kind === 'term' ? 'tabpanel' : undefined}>
        {spec.kind === 'term' && tab === 'brief' ? briefBody : detailBody}
      </div>
    </FloatingWindow>
  );
}
