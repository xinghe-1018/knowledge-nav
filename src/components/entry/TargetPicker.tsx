/**
 * 定向直达·输入与联想（OUTLINE-M13 §M13.1 / D2 / D8）：
 * 入口顶部一张紧凑卡：输入方向/知识点 → 本地联想浮层 → 回车或点「直接学」进确认门。
 *
 * - 不写任何 store（纯输入 + 回调）；确认与落库在 EntryPage / targetEntry.openTarget；
 * - 联想 0 token：已学节点（优先走检索后端 fuse.js，150ms 防抖；失败/不可用降级本地匹配）
 *   → 方向池 → 术语库 → 末条新建项；
 * - 术语项点选只回调 onPick({kind:'term'})，由 EntryPage 开简介悬浮窗（不建节点）。
 */
import { useEffect, useId, useMemo, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { TextInput } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { MasteryDot, MASTERY_LABEL } from '@/components/ui/MasteryDot';
import { DIRECTION_POOL } from '@/lib/demo';
import { getRetrievalBackend, nextRequestId } from '@/services/retrieval';
import {
  normalizeTargetQuery,
  suggestTargets,
  TARGET_SUGGESTION_LIMIT,
  type TargetSuggestion,
} from '@/services/targetEntry';
import { buildTermIndex, type TermEntry } from '@/services/termIndex';
import { useCognitionStore } from '@/stores/cognitionStore';

/** 输入框的可访问名（e2e 与读屏共用）。 */
export const TARGET_INPUT_LABEL = '定向直达：输入方向或知识点';
/** 联想防抖（与知识树搜索同款 150ms）。 */
const ASSOC_DEBOUNCE_MS = 150;
/** 检索后端最多要多少个节点命中（最终还会按访问次数/中文序重排，再截到 8 条）。 */
const BACKEND_NODE_LIMIT = 16;

export interface TargetPickerProps {
  /** 选中某条联想（node/pool/concept → 确认门；term → 简介悬浮窗）。 */
  onPick: (suggestion: TargetSuggestion) => void;
  /** 回车 / 点「直接学」：用当前输入直接进确认门（已归一、已校验）。 */
  onDirect: (label: string) => void;
  disabled?: boolean;
}

function SourceBadge({ suggestion }: { suggestion: TargetSuggestion }) {
  if (suggestion.source === 'new') {
    return <Badge tone="warning" icon={<Icon name="sparkles" size={11} />}>新建</Badge>;
  }
  if (suggestion.source === 'term') {
    return <Badge tone="outline" icon={<Icon name="book" size={11} />}>术语</Badge>;
  }
  if (suggestion.kind === 'direction') {
    return <Badge tone="accent" icon={<Icon name="signpost" size={11} />}>方向</Badge>;
  }
  return <Badge tone="neutral" icon={<Icon name="compass" size={11} />}>知识点</Badge>;
}

function suggestionText(suggestion: TargetSuggestion): string {
  if (suggestion.source === 'new') {
    return '按' + (suggestion.kind === 'direction' ? '新方向' : '新知识点') + '学「' + suggestion.label + '」';
  }
  return suggestion.label;
}

export function TargetPicker({ onPick, onDirect, disabled = false }: TargetPickerProps) {
  const nodes = useCognitionStore((s) => s.nodes);
  const edges = useCognitionStore((s) => s.edges);
  const states = useCognitionStore((s) => s.states);

  const inputId = useId();
  const listboxId = inputId + '-listbox';
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  /** 检索后端（fuse.js）返回的节点 id；null = 还没回来/不可用 → 用本地匹配降级。 */
  const [backendIds, setBackendIds] = useState<readonly string[] | null>(null);

  const terms = useMemo(() => {
    if (Object.keys(nodes).length === 0) return [] as TermEntry[];
    const index = buildTermIndex({ nodes, edges, states });
    const flat: TermEntry[] = [];
    for (const group of index.groups) flat.push(...group.terms);
    return flat;
  }, [nodes, edges, states]);

  const suggestions = useMemo(
    () =>
      suggestTargets({
        query,
        nodes,
        states,
        pool: DIRECTION_POOL,
        terms,
        limit: TARGET_SUGGESTION_LIMIT,
        ...(backendIds === null ? {} : { nodeIds: backendIds }),
      }),
    [query, nodes, states, terms, backendIds],
  );

  const showList = open && query.trim().length > 0;

  // 检索后端（fuse.js）：150ms 防抖；失败 / 未初始化 / 没有节点时静默退回本地匹配（backendIds 保持 null）。
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length === 0) {
      setBackendIds(null);
      return undefined;
    }
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const labels = Object.values(nodes).map((node) => ({ id: node.id, label: node.label }));
      if (labels.length === 0) {
        if (!cancelled) setBackendIds(null);
        return;
      }
      try {
        const requestId = nextRequestId('target');
        void getRetrievalBackend()
          .request({ kind: 'search', requestId, input: { labels, query: trimmed, limit: BACKEND_NODE_LIMIT } }, { signal: controller.signal })
          .then((response) => {
            if (cancelled) return;
            if (response.ok && response.kind === 'search') setBackendIds(response.ids);
          })
          .catch(() => {
            // 后端超时/取消/异常：保留本地匹配结果，不打扰用户
          });
      } catch {
        // 后端未初始化等：本地匹配兜底
      }
    }, ASSOC_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query, nodes]);

  // 联想条数变化时把高亮夹回合法范围（避免上下键越界后没有选中项）。
  useEffect(() => {
    setActiveIndex((index) => Math.min(index, Math.max(0, suggestions.length - 1)));
  }, [suggestions.length]);

  // 「/」聚焦：只在入口页（本组件挂载时）生效，输入框/文本域/contentEditable 内不抢键。
  useEffect(() => {
    const handler = (event: globalThis.KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target !== null && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return;
      }
      event.preventDefault();
      document.getElementById(inputId)?.focus();
      if (query.trim().length > 0) setOpen(true);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [inputId, query]);

  // 点卡片外面收起浮层（输入框与「直接学」按钮都在 ref 范围内）。
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open || rootEl === null) return undefined;
    const handler = (event: MouseEvent) => {
      if (event.target instanceof Node && !rootEl.contains(event.target)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open, rootEl]);

  const changeQuery = (value: string) => {
    setQuery(value);
    setOpen(true);
    setActiveIndex(0);
    setError(null);
    setBackendIds(null);
  };

  const choose = (suggestion: TargetSuggestion) => {
    setQuery(suggestion.label);
    setOpen(false);
    setActiveIndex(0);
    setBackendIds(null);
    setError(null);
    onPick(suggestion);
  };

  const submitDirect = () => {
    const normalized = normalizeTargetQuery(query);
    if (!normalized.ok) {
      setError(normalized.reason);
      setOpen(false);
      return;
    }
    setError(null);
    setOpen(false);
    onDirect(normalized.label);
  };

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!showList && query.trim().length > 0) setOpen(true);
      if (suggestions.length > 0) setActiveIndex((index) => Math.min(suggestions.length - 1, index + 1));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((index) => Math.max(0, index - 1));
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const picked = showList ? suggestions[activeIndex] : undefined;
      if (picked !== undefined) choose(picked);
      else submitDirect();
      return;
    }
    if (event.key === 'Escape') {
      if (showList) {
        event.preventDefault();
        setOpen(false);
      } else {
        setError(null);
      }
    }
  };

  const liveText = query.trim().length === 0
    ? ''
    : showList
      ? (suggestions.length > 0 ? '找到 ' + suggestions.length + ' 个匹配，方向键选择，回车确认' : '没有匹配，至少输入 2 个字可以直接新建')
      : '联想已收起';

  return (
    <Card className="mb-5" data-target-picker>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Icon name="signpost" size={16} className="text-teal" />
          定向直达
        </h2>
        <span className="text-[11px] text-muted">联想全在本地，不花 token</span>
      </div>
      <p className="mt-1 text-sm text-muted">
        已经知道要学什么？直接点名一个方向或知识点——跳过小测，学完想补测随时补。
      </p>
      <div ref={setRootEl} className="relative mt-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 basis-64">
          <Icon name="search" size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <TextInput
            id={inputId}
            className="pl-9 pr-9"
            placeholder="输入方向或知识点，比如：梯度下降、计算机…"
            value={query}
            onChange={(event) => changeQuery(event.target.value)}
            onKeyDown={onInputKeyDown}
            onFocus={() => { if (query.trim().length > 0) setOpen(true); }}
            role="combobox"
            aria-label={TARGET_INPUT_LABEL}
            aria-expanded={showList}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={showList && suggestions[activeIndex] !== undefined ? listboxId + '-opt-' + activeIndex : undefined}
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
          />
          {query.length === 0 ? (
            <kbd
              aria-hidden="true"
              className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rounded border border-line bg-sunken px-1.5 py-0.5 text-[10px] font-medium text-muted"
              title="按 / 聚焦输入框"
            >
              /
            </kbd>
          ) : null}
          {showList ? (
            <ul
              id={listboxId}
              role="listbox"
              aria-label="定向直达联想"
              className="absolute left-0 right-0 top-full z-40 mt-1.5 max-h-80 overflow-y-auto rounded-lg border-2 border-line-strong bg-surface p-1 shadow-card"
            >
              {suggestions.length === 0 ? (
                <li className="px-3 py-2.5 text-sm text-muted">
                  没有匹配。至少输入 2 个字就能新建一个{query.trim().length < 2 ? '（现在还太短）' : ''}；纯符号不算数。
                </li>
              ) : (
                suggestions.map((suggestion, index) => {
                  const active = index === activeIndex;
                  return (
                    <li
                      key={suggestion.source + ':' + suggestion.canonicalKey + ':' + (suggestion.termKey ?? '')}
                      id={listboxId + '-opt-' + index}
                      role="option"
                      aria-selected={active}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => choose(suggestion)}
                      className={[
                        'flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-sm transition-colors',
                        active ? 'bg-accent-soft' : 'hover:bg-sunken',
                      ].join(' ')}
                    >
                      <SourceBadge suggestion={suggestion} />
                      <span className="min-w-0 flex-1 truncate font-medium text-ink">{suggestionText(suggestion)}</span>
                      {suggestion.source === 'node' ? (
                        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted">
                          <MasteryDot mastery={suggestion.mastery ?? 'unknown'} size={7} />
                          {MASTERY_LABEL[suggestion.mastery ?? 'unknown']} · 访问 {suggestion.visitCount ?? 0} 次
                        </span>
                      ) : suggestion.source === 'pool' ? (
                        <span className="shrink-0 text-[11px] text-muted">方向池</span>
                      ) : suggestion.source === 'term' ? (
                        <span className="shrink-0 text-[11px] text-muted">术语库</span>
                      ) : (
                        <span className="shrink-0 text-[11px] text-muted">回车直接学</span>
                      )}
                    </li>
                  );
                })
              )}
            </ul>
          ) : null}
        </div>
        <Button
          variant="primary"
          icon={<Icon name="compass" size={15} />}
          onClick={submitDirect}
          disabled={disabled || query.trim().length === 0}
          title="用当前输入直接学（Enter）"
        >
          直接学
        </Button>
      </div>
      {error !== null ? (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-danger" role="alert">
          <Icon name="alert" size={13} />
          {error}
        </p>
      ) : null}
      <p className="sr-only" aria-live="polite">{liveText}</p>
    </Card>
  );
}
