import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Icon } from './Icon';
import { autoMarkTerms } from '@/services/autoTerms';
import { openKeyword } from '@/services/keywordNav';

/**
 * 把 §7.3 标记 [[term:key|文本]] / [[kw:key|文本]] 转成 markdown 链接，
 * 再由自定义 a 组件渲染成「术语弹窗触发」/「关键词下钻」胶囊按钮。
 * 内容来自本机 mock / 受控 LLM，urlTransform 直通以保留 term:/kw: 协议。
 *
 * 友好化排版（2026-12-08 晚用户改令）：章节标题带语义色图标胶囊；列表行是圆角卡片
 * （ul 圆点 / ol 编号胶囊）；（补充说明）（延伸思考）（实践建议）（边界提醒）四类收尾段
 * 渲染成对应色系的 callout 卡片，不再是一坨纯文本。
 */
/** micromark 会把链接目标里的非 ASCII 百分号编码（term:算法 → term:%E7%AE%97…），取键时须解码还原。 */
function safeDecodeKey(raw: string): string {
  try { return decodeURIComponent(raw); } catch { return raw; }
}

function injectMarkers(md: string): string {
  return md.replace(
    /\[\[(term-auto|term|kw):([^\]|]+)\|([^\]]+)\]\]/g,
    (_m, kind: string, key: string, text: string) => '[' + text + '](' + kind + ':' + key + ')',
  );
}

function nodeText(children: ReactNode): string {
  if (typeof children === 'string') return children;
  if (typeof children === 'number') return String(children);
  if (Array.isArray(children)) return children.map(nodeText).join('');
  if (children && typeof children === 'object' && 'props' in children) {
    return nodeText((children as { props?: { children?: ReactNode } }).props?.children);
  }
  return '';
}

/** 去掉 callout 前缀（只动字符串子节点，保留 strong/em 等结构）。 */
function stripPrefix(children: ReactNode, prefix: string): ReactNode {
  if (typeof children === 'string') {
    return children.startsWith(prefix) ? children.slice(prefix.length) : children;
  }
  if (Array.isArray(children)) {
    let done = false;
    return children.map((c) => {
      if (!done && typeof c === 'string' && c.startsWith(prefix)) { done = true; return c.slice(prefix.length); }
      if (!done) { const r = stripPrefix(c, prefix); if (r !== c) done = true; return r; }
      return c;
    });
  }
  return children;
}

const CALLOUTS = {
  补充说明: { icon: 'chest', tag: '物品', card: 'border-2 border-dashed border-accent bg-accent-soft/40', chip: 'bg-accent text-on-solid' },
  延伸思考: { icon: 'star', tag: '稀有', card: 'border-2 border-dashed border-rose bg-rose-soft/40', chip: 'bg-rose text-on-solid' },
  实践建议: { icon: 'flag', tag: '任务', card: 'border-2 border-dashed border-teal bg-teal-soft/40', chip: 'bg-teal text-on-solid' },
  边界提醒: { icon: 'alert', tag: '陷阱', card: 'border-2 border-dashed border-warning bg-warning-soft/50', chip: 'bg-warning text-on-solid' },
} as const;
type CalloutLabel = keyof typeof CALLOUTS;

function sectionMeta(title: string): { icon: 'alert' | 'compass' | 'link' | 'book' | 'sparkles'; chip: string } {
  if (/误区|陷阱|易错|注意/.test(title)) return { icon: 'alert', chip: 'bg-warning-soft text-warning' };
  if (/下一步|探索|练习|行动/.test(title)) return { icon: 'compass', chip: 'bg-teal-soft text-teal' };
  if (/来源|参考|引用/.test(title)) return { icon: 'link', chip: 'bg-sunken text-muted' };
  if (/概念|定义|关键|是什么/.test(title)) return { icon: 'book', chip: 'bg-accent-soft text-accent-hover' };
  return { icon: 'sparkles', chip: 'bg-rose-soft text-rose' };
}

const TERM_CLASS =
  // 垂直光学对齐靠 .kn-capsule（index.css）：align-middle 按 x-height 居中，中文字形墨迹更高，需上移 1.5px，见 OUTLINE §12.al。
  'capsule kn-capsule sweep-accent inline-flex items-center gap-1 rounded-full border-2 border-accent px-2.5 py-1 align-middle text-[13px] font-bold leading-none text-accent-hover hover:bg-accent-line/30';
const AUTO_TERM_CLASS =
  // 自动识别出来的专业词：不抢手打 [[term]] 的蓝胶囊视觉，只给虚线下划线，避免正文被胶囊淹没（OUTLINE §12.ay）
  'cursor-help rounded-sm text-ink underline decoration-accent/60 decoration-dotted decoration-2 underline-offset-4 hover:bg-accent-soft/60 hover:decoration-accent';
const KW_CLASS =
  'capsule kn-capsule sweep-teal inline-flex items-center gap-1 rounded-full border-2 border-ink/70 px-2.5 py-1 align-middle text-[13px] font-bold leading-none text-on-solid hover:bg-teal/90';
/**
 * 关键词胶囊拆成两半（m09891）：左半「进去学」、右半「先收藏」。
 * 不能在一个 button 里再套 button（非法 HTML，读屏/键盘只认得到一个动作），
 * 所以用 span 包住两个真按钮。
 *
 * 药丸外观必须整体挂在外层 span 上（m11613 图一「未填充完全」）：两个按钮宽度是小数，
 * 浏览器亚像素排版在接缝处会留 1px 的父级透底（= 纸底色），背景/边框再分给两个盒子，
 * 看起来就是「右半块挂上去、没填满」。现在外层是一颗实心药丸，两个按钮只做透明热区，
 * 分隔线画成 white/30 压在 teal 实心底上（而不是压在纸底上）。
 * .capsule 的 hover 上浮与 .kn-capsule 的光学补偿也都留在这层，避免子按钮各补偿一次。
 */
const KW_SHELL_CLASS =
  'capsule kn-capsule inline-flex items-stretch overflow-hidden rounded-full border-2 border-ink/70 bg-teal align-middle text-[13px] font-bold leading-none text-on-solid';
const KW_LEFT_CLASS =
  'inline-flex items-center gap-1 px-2.5 py-1 text-on-solid hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/90';
const KW_BOOKMARK_CLASS =
  'inline-flex items-center border-l-2 border-white/30 px-1.5 py-1 text-on-solid hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/90';

/**
 * 没有 onKwClick 时的关键词胶囊（M7.1）：自己完成「复用/新建节点 → 压栈 → 导航」，
 * 并自带加载/失败态。做成独立组件是为了让 busy 状态不参与 MarkdownView 的 memo——
 * 否则点一下胶囊就会重建整棵 markdown 子树、把入场动效重放一遍。
 */
function KeywordFallbackButton(props: {
  canonicalKey: string;
  displayText?: string;
  parentNodeId?: string;
  className: string;
  title: string;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void openKeyword({
      key: props.canonicalKey,
      ...(props.displayText === undefined ? {} : { displayText: props.displayText }),
      ...(props.parentNodeId === undefined ? {} : { parentNodeId: props.parentNodeId }),
    })
      .then((result) => {
        navigate('/node/' + encodeURIComponent(result.nodeId));
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : '打不开这个关键词');
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <>
      <button
        type="button"
        className={props.className + ' disabled:cursor-wait'}
        onClick={open}
        disabled={busy}
        aria-busy={busy}
        title={props.title}
      >
        {props.children}
        {busy ? (
          <Icon name="loader" size={12} className="animate-spin opacity-60" />
        ) : (
          <Icon name="chevron-right" size={12} className="opacity-60" />
        )}
      </button>
      {error !== null ? (
        <span role="alert" className="ml-1 text-xs font-medium text-warning">
          {error}
        </span>
      ) : null}
    </>
  );
}

export interface MarkdownViewProps {
  content: string;
  /** 点击 [[term]] 时回调（页面据此打开术语悬浮窗，不压栈）。 */
  onTermClick?: (termKey: string) => void;
  /**
   * 点击 [[kw]] 时回调（key = canonicalKey）。页面据此复用/新建节点、压栈并导航；
   * 不传时退回按 canonicalKey 直接拼 /node/:key（NodePage 会按 canonicalKey 兜底解析）。
   */
  onKwClick?: (canonicalKey: string, displayText?: string) => void;
  /**
   * 关键词胶囊右半边「加入书签」（m09891）。不传时胶囊保持原样（只有下钻一个动作）。
   * 注意：这里不做「已收藏」按下态 —— markdown 子树按 content  memo，
   * 让书签状态参与重渲染会把整篇正文的入场动效重放一遍（见下方 handlers ref 注释）。
   * 收藏结果由页面顶部的回执条告知。
   */
  onKwBookmark?: (canonicalKey: string, displayText?: string) => void;
  /**
   * 当前正文属于哪个节点：没有 onKwClick 时，新关键词会连到这个节点下（M7.1）。
   * 术语页传入的是「来源节点」，未知节点页没有可连的父节点。
   */
  parentNodeId?: string;
  /**
   * 右键 [[term]] / 自动识别的术语（M8.1）：页面据此弹「悬浮简介 / 悬浮详细」菜单。
   * 不传时右键走浏览器默认菜单（正文里选中文字复制仍然可用）。
   */
  onTermContextMenu?: (termKey: string, x: number, y: number) => void;
  /** 右键 [[kw]] 关键词胶囊（M8.1）：页面据此弹「悬浮详细 / 进入学习」菜单。 */
  onKwContextMenu?: (canonicalKey: string, displayText: string | undefined, x: number, y: number) => void;
  className?: string;
}

export function MarkdownView({
  content,
  onTermClick,
  onKwClick,
  onKwBookmark,
  parentNodeId,
  onTermContextMenu,
  onKwContextMenu,
  className,
}: MarkdownViewProps) {
  const navigate = useNavigate();
  // 回调放 ref：React 每次渲染都新建箭头函数，若直接进 useMemo 依赖会让 components 每次都变，
  // 进而导致整棵 markdown 子树重建（滚动时父组件因写滚动位置重渲染 → 动效重放/闪烁，2026-12-08 用户实测）
  const handlers = useRef({ onTermClick, onKwClick, onKwBookmark, parentNodeId, onTermContextMenu, onKwContextMenu });
  handlers.current = { onTermClick, onKwClick, onKwBookmark, parentNodeId, onTermContextMenu, onKwContextMenu };

  const components = useMemo<Components>(() => ({
    h1: ({ children }) => <h1 className="mt-2 mb-3 text-xl font-semibold text-ink">{children}</h1>,
    h2: ({ children }) => {
      const meta = sectionMeta(nodeText(children));
      return (
        <h2 className="mt-8 mb-3 flex items-center gap-2.5 text-lg font-semibold text-ink">
          <span className={'flex h-7 w-7 shrink-0 items-center justify-center rounded-full ' + meta.chip}>
            <Icon name={meta.icon} size={14} />
          </span>
          <span className="relative inline-block">
            {children}
            <svg className="kn-uline" viewBox="0 0 120 8" preserveAspectRatio="none" aria-hidden="true">
              <path d="M2 5 C 30 2, 60 7, 118 4" fill="none" stroke="var(--color-warning)" strokeWidth="3" strokeLinecap="round" />
            </svg>
          </span>
          <span className="ml-1 h-px min-w-4 flex-1 bg-line" />
        </h2>
      );
    },
    h3: ({ children }) => {
      const meta = sectionMeta(nodeText(children));
      return (
        <h3 className="mt-6 mb-2.5 flex items-center gap-2 text-base font-semibold text-ink">
          <span className={'flex h-6 w-6 shrink-0 items-center justify-center rounded-full ' + meta.chip}>
            <Icon name={meta.icon} size={13} />
          </span>
          <span className="relative inline-block">
            {children}
            <svg className="kn-uline" viewBox="0 0 120 8" preserveAspectRatio="none" aria-hidden="true">
              <path d="M2 5 C 30 2, 60 7, 118 4" fill="none" stroke="var(--color-warning)" strokeWidth="3" strokeLinecap="round" />
            </svg>
          </span>
          <span className="ml-1 h-px min-w-4 flex-1 bg-line" />
        </h3>
      );
    },
    p: ({ children }) => {
      const text = nodeText(children);
      const m = text.match(/^（(补充说明|延伸思考|实践建议|边界提醒)）\s*/);
      if (m) {
        const label = m[1] as CalloutLabel;
        const meta = CALLOUTS[label];
        return (
          <div className={'my-4 rounded-xl border px-4 py-3 ' + meta.card}>
            <span className={'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ' + meta.chip}>
              <Icon name={meta.icon} size={12} />
              {meta.tag} · {label}
            </span>
            <p className="mt-2 text-[15px] leading-7 text-ink-soft">{stripPrefix(children, m[0])}</p>
          </div>
        );
      }
      return <p className="my-3 text-[15px] leading-7 text-ink-soft">{children}</p>;
    },
    ul: ({ children }) => <ul className="kn-ul my-3 space-y-2">{children}</ul>,
    ol: ({ children }) => <ol className="kn-ol my-3 space-y-2">{children}</ol>,
    // 子节点必须包一层普通流容器：直接当 flex 子项时，开头的 <strong>「符号主义：」会被压成
    // 1 个字宽竖排（CJK 任意处可断行），出现「符号主 / 义：」这种错位（2026-12-08 用户截图）
    li: ({ children }) => (
      <li className="kn-li flex items-start gap-2.5 rounded-xl border-2 border-line bg-sunken px-4 py-2.5 text-[15px] leading-7 text-ink-soft">
        <div className="min-w-0 flex-1">{children}</div>
      </li>
    ),
    strong: ({ children }) => <strong className="font-semibold text-ink">{children}</strong>,
    blockquote: ({ children }) => (
      <blockquote className="kn-note my-4 rounded-xl border border-rose-line bg-rose-soft/40 px-4 py-3 text-[15px] text-ink-soft [&>p]:my-1">
        {children}
      </blockquote>
    ),
    code: ({ children }) => <code className="rounded-full bg-sunken px-2 py-0.5 font-mono text-[13px] text-accent-hover">{children}</code>,
    pre: ({ children }) => <pre className="my-4 overflow-auto rounded-xl bg-sunken p-4 font-mono text-[13px] leading-6">{children}</pre>,
    hr: () => <hr className="my-6 border-line" />,
    table: ({ children }) => <div className="my-4 overflow-auto"><table className="w-full border-collapse text-sm">{children}</table></div>,
    th: ({ children }) => <th className="border border-line bg-sunken px-3 py-2 text-left font-semibold text-ink">{children}</th>,
    td: ({ children }) => <td className="border border-line px-3 py-2 text-ink-soft">{children}</td>,
    a: ({ href, children }) => {
      if (href && href.startsWith('term-auto:')) {
        const key = safeDecodeKey(href.slice(10));
        return (
          <button
            type="button"
            className={AUTO_TERM_CLASS}
            title="专业术语：点一下看解释"
            onClick={() => {
              if (handlers.current.onTermClick) handlers.current.onTermClick(key);
              else navigate('/term/' + encodeURIComponent(key));
            }}
            onContextMenu={(event) => {
              const handler = handlers.current.onTermContextMenu;
              if (handler === undefined) return;
              event.preventDefault();
              handler(key, event.clientX, event.clientY);
            }}
          >
            {children}
          </button>
        );
      }
      if (href && href.startsWith('term:')) {
        const key = safeDecodeKey(href.slice(5));
        return (
          <button
            type="button"
            className={TERM_CLASS}
            onClick={() => handlers.current.onTermClick?.(key)}
            onContextMenu={(event) => {
              const handler = handlers.current.onTermContextMenu;
              if (handler === undefined) return;
              event.preventDefault();
              handler(key, event.clientX, event.clientY);
            }}
          >
            {children}
            <Icon name="bookmark" size={12} className="opacity-60" />
          </button>
        );
      }
      if (href && href.startsWith('kw:')) {
        const key = safeDecodeKey(href.slice(3));
        // 保留显示文本（C++ 的 canonicalKey 是 c++，节点 label 应显示 C++，审计 MINOR-4）
        const displayText = Array.isArray(children)
          ? children.map((c) => (typeof c === 'string' ? c : '')).join('')
          : typeof children === 'string' ? children : undefined;
        const kwClick = handlers.current.onKwClick;
        const onBookmark = handlers.current.onKwBookmark;
        // M7.1：以前没有 onKwClick 就裸跳 /node/:key —— 那个节点并不存在，用户掉进
        // 「没有找到这个节点」死胡同。现在退回 KeywordFallbackButton：真的建点/复用再跳。
        const fallback = (fallbackClass: string) => (
          <KeywordFallbackButton
            canonicalKey={key}
            {...(displayText === undefined ? {} : { displayText })}
            {...(handlers.current.parentNodeId === undefined
              ? {}
              : { parentNodeId: handlers.current.parentNodeId })}
            className={fallbackClass}
            title="进去学这个关键词"
          >
            {children}
          </KeywordFallbackButton>
        );
        if (onBookmark === undefined) {
          return kwClick !== undefined ? (
            <button
              type="button"
              className={KW_CLASS}
              onClick={() => kwClick(key, displayText)}
              onContextMenu={(event) => {
                const handler = handlers.current.onKwContextMenu;
                if (handler === undefined) return;
                event.preventDefault();
                handler(key, displayText, event.clientX, event.clientY);
              }}
            >
              {children}
              <Icon name="chevron-right" size={12} className="opacity-60" />
            </button>
          ) : (
            fallback(KW_CLASS)
          );
        }
        return (
          <span
            className={KW_SHELL_CLASS}
            onContextMenu={(event) => {
              const handler = handlers.current.onKwContextMenu;
              if (handler === undefined) return;
              event.preventDefault();
              handler(key, displayText, event.clientX, event.clientY);
            }}
          >
            {kwClick !== undefined ? (
              <button type="button" className={KW_LEFT_CLASS} onClick={() => kwClick(key, displayText)} title="进去学这个关键词">
                {children}
                <Icon name="chevron-right" size={12} className="opacity-60" />
              </button>
            ) : (
              fallback(KW_LEFT_CLASS)
            )}
            <button
              type="button"
              className={KW_BOOKMARK_CLASS}
              onClick={() => onBookmark(key, displayText)}
              aria-label={'把「' + (displayText ?? key) + '」加入书签'}
              title="先存起来，稍后再学（不建节点、不烧 token）；再点一次取消收藏"
            >
              <Icon name="bookmark-plus" size={12} />
            </button>
          </span>
        );
      }
      return (
        <a href={href} target="_blank" rel="noreferrer" className="text-accent underline underline-offset-2 hover:text-accent-hover">
          {children}
        </a>
      );
    },
  }), [navigate]);

  // 正文只在内容变化时重新解析（react-markdown 解析开销大）。这里不做逐块入场：
  // 流式输出或追问刷新时会反复重放，阅读中的正文应当稳定，动效留给「新内容到达」的外层容器。
  const rendered = useMemo(
    () => (
      <Markdown remarkPlugins={[remarkGfm]} components={components} urlTransform={(url) => url}>
        {injectMarkers(autoMarkTerms(content))}
      </Markdown>
    ),
    [content, components],
  );

  return <div className={className}>{rendered}</div>;
}
