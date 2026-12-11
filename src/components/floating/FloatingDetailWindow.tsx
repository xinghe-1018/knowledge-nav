import { useEffect, useRef, useState } from 'react';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { MarkdownView } from '../ui/MarkdownView';
import { Skeleton } from '../ui/Skeleton';
import { FloatingWindow } from './FloatingWindow';
import { loadTermDetail } from '@/services/termLookup';
import { ensureNodeContent } from '@/services/nodeContent';
import { toggleKeywordBookmark } from '@/services/bookmarks';
import { useBookmarkStore } from '@/stores/bookmarkStore';
import { useCognitionStore } from '@/stores/cognitionStore';
import type { NodeContent } from '@/types';

/**
 * 悬浮详细窗（M8.1，OUTLINE-NEXT §4）：右键术语/知识点就地看详细，**不导航、不压栈**。
 * - 术语走 T8（与 /term/:key 同一份内容与缓存键，两边互相命中）；
 * - 知识点走 T6（ensureNodeContent：命中节点上已有内容就不烧 token；没有则流式生成）；
 * - 窗内正文里的胶囊仍可点：术语 → 再开一个术语窗；关键词 → 再开一个知识点窗（受 3 个上限约束）。
 */

export type FloatingDetailSpec =
  | { kind: 'term'; termKey: string; label: string; context: string }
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
  const [content, setContent] = useState<NodeContent | null>(null);
  const [stream, setStream] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const alive = useRef(true);
  // 用稳定的 key 做依赖：spec 是每次渲染新建的对象，直接进 deps 会无限重载
  const specKey = spec.kind === 'term' ? 'term:' + spec.termKey + ':' + spec.context : 'node:' + spec.nodeId;

  const title = spec.kind === 'term' ? spec.label || spec.termKey : spec.label;
  const canonicalKey = spec.kind === 'term' ? spec.termKey : (nodes[spec.nodeId]?.canonicalKey ?? spec.label);
  const bookmarked = bookmarks.some((item) => item.canonicalKey === canonicalKey);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setContent(null);
    setStream('');
    const fail = (caught: unknown) => {
      if (cancelled) return;
      setError(caught instanceof Error ? caught.message : String(caught));
      setLoading(false);
    };
    if (spec.kind === 'term') {
      loadTermDetail({ termKey: spec.termKey, label: spec.label || spec.termKey, context: spec.context })
        .then((result) => {
          if (cancelled) return;
          setContent(result);
          setLoading(false);
        })
        .catch(fail);
    } else {
      ensureNodeContent(spec.nodeId, {
        onDelta: (snapshot) => { if (!cancelled) setStream(snapshot); },
      })
        .then((result) => {
          if (cancelled) return;
          setContent(result.content);
          setLoading(false);
        })
        .catch(fail);
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- spec 用 specKey 表达变化
  }, [specKey, attempt]);

  const retry = () => setAttempt((value) => value + 1);
  const markdown = content?.markdown ?? stream;
  const showStream = loading && stream.length > 0;

  return (
    <FloatingWindow
      title={title}
      subtitle={spec.kind === 'term' ? '术语详细 · T8' : '知识点 · T6'}
      icon={spec.kind === 'term' ? 'bookmark' : 'network'}
      zIndex={45 + (stackIndex % 3)}
      onClose={onClose}
      busy={loading}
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
          <Button size="sm" variant="ghost" onClick={onClose}>关闭</Button>
        </div>
      }
    >
      {error !== null ? (
        <div className="space-y-2">
          <p className="text-sm text-danger">{error}</p>
          <p className="text-xs text-muted">检查模型设置后重试；或者先关掉这个窗，稍后再看。</p>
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
        <p className="text-sm text-muted">没拿到内容。可以重试一次，或先在新页打开。</p>
      ) : (
        <MarkdownView
          content={markdown}
          onTermClick={(termKey) => onOpenTerm(termKey, title)}
          onKwClick={(key, display) => onOpenConcept(key, display ?? key)}
        />
      )}
    </FloatingWindow>
  );
}
