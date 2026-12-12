/**
 * 书签页（2026-12-11 用户 m09891）。
 *
 * 用户要解决的两件事：
 * ① 学着学着冒出好几个想学的知识点，但一次只能进一个 → 先「插个书签」存起来，不必立刻点进去；
 * ② 往下钻几层就忘了当初想学哪几个 → 每条书签都记着**收藏时那一页**，
 *    「回到收藏处」把视图栈截回那一页（当时的候选批次一起回来），剩下的候选还在原地等着。
 *
 * 所以这里默认**按收藏位置分组**：同一页收藏的几条摆在一起，组头直接给「回到这一页」。
 * 本页不参与视图栈（routeViewOf 返回 null，与设置页/术语库同口径）：
 * 它是一个工具台，不是学习路径上的一站；从这儿跳走才压栈。
 */
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { Badge } from '@/components/ui/Badge';
import { Icon } from '@/components/ui/Icon';
import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/Field';
import { EmptyState } from '@/components/ui/StateViews';
import { DifficultyMeter } from '@/components/ui/DifficultyMeter';
import { DIFFICULTY_META } from '@/services/difficulty';
import { RELATION_META } from '@/lib/demo';
import { useBookmarkStore } from '@/stores/bookmarkStore';
import { useCognitionStore } from '@/stores/cognitionStore';
import {
  BOOKMARK_SOURCE_LABEL,
  groupBookmarksByOrigin,
  openBookmarkTarget,
  returnToOrigin,
} from '@/services/bookmarks';
import type { Bookmark } from '@/types';

type Filter = 'pending' | 'done' | 'all';

/** 收藏时间的口语化显示（清单里「多久之前插的书签」比绝对时间更有用）。 */
function agoLabel(at: number, now: number): string {
  const diff = Math.max(0, now - at);
  const minute = 60_000;
  if (diff < minute) return '刚刚';
  if (diff < 60 * minute) return Math.floor(diff / minute) + ' 分钟前';
  if (diff < 24 * 60 * minute) return Math.floor(diff / (60 * minute)) + ' 小时前';
  if (diff < 30 * 24 * 60 * minute) return Math.floor(diff / (24 * 60 * minute)) + ' 天前';
  const date = new Date(at);
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
}

export function BookmarksPage() {
  const navigate = useNavigate();
  const bookmarks = useBookmarkStore((s) => s.bookmarks);
  const setStatus = useBookmarkStore((s) => s.setStatus);
  const remove = useBookmarkStore((s) => s.remove);
  const hydrate = useBookmarkStore((s) => s.hydrate);
  const nodes = useCognitionStore((s) => s.nodes);

  const [filter, setFilter] = useState<Filter>('pending');
  const [grouped, setGrouped] = useState(true);
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 删除后的后悔药：书签是用户意图，误删一条比误删一个节点更烦。 */
  const [removed, setRemoved] = useState<Bookmark | null>(null);
  const now = Date.now();

  const pendingTotal = bookmarks.filter((item) => item.status === 'pending').length;
  const doneTotal = bookmarks.length - pendingTotal;

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return bookmarks
      .filter((item) => (filter === 'all' ? true : item.status === filter))
      .filter((item) => q === '' || item.label.toLowerCase().includes(q) || (item.reason ?? '').toLowerCase().includes(q))
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [bookmarks, filter, query]);

  const groups = useMemo(() => groupBookmarksByOrigin(visible, nodes), [visible, nodes]);

  const startLearning = async (bookmark: Bookmark): Promise<void> => {
    if (busyId !== null) return;
    setBusyId(bookmark.id);
    setError(null);
    setNote(null);
    try {
      const nodeId = await openBookmarkTarget(bookmark);
      navigate('/node/' + encodeURIComponent(nodeId));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusyId(null);
    }
  };

  const backToOrigin = (bookmark: Bookmark): void => {
    setError(null);
    const result = returnToOrigin(bookmark);
    if (!result.ok) {
      setNote(result.reason);
      return;
    }
    setNote(null);
    navigate(result.route);
  };

  const drop = (bookmark: Bookmark): void => {
    remove(bookmark.id);
    setRemoved(bookmark);
    setNote('已移除书签「' + bookmark.label + '」。');
  };

  const undoDrop = (): void => {
    if (removed === null) return;
    hydrate([...useBookmarkStore.getState().bookmarks, removed]);
    setRemoved(null);
    setNote(null);
  };

  const row = (bookmark: Bookmark) => {
    const originGone = bookmark.originNodeId !== undefined && nodes[bookmark.originNodeId] === undefined;
    const done = bookmark.status === 'done';
    return (
      <li
        key={bookmark.id}
        className="chip-quest flex flex-wrap items-start gap-3 rounded-xl border border-line bg-surface p-4 sticker"
        data-bookmark={bookmark.canonicalKey}
        data-status={bookmark.status}
      >
        <span
          aria-hidden="true"
          className={[
            'flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2',
            done ? 'border-success/40 bg-success-soft text-success' : 'border-teal/50 bg-teal-soft text-teal',
          ].join(' ')}
        >
          <Icon name={done ? 'bookmark-check' : 'bookmark-plus'} size={15} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className="max-w-full truncate rounded text-left text-[15px] font-semibold text-ink hover:text-accent-hover"
              onClick={() => void startLearning(bookmark)}
              title="打开这个知识点（还没建节点的话，这时才建）"
            >
              {bookmark.label}
            </button>
            <Badge tone="outline">{BOOKMARK_SOURCE_LABEL[bookmark.source]}</Badge>
            {bookmark.relation !== undefined ? (
              <Badge tone={bookmark.relation === 'subtopic' ? 'accent' : bookmark.relation === 'confusable' ? 'warning' : 'neutral'}>
                {RELATION_META[bookmark.relation].label}
              </Badge>
            ) : null}
            {bookmark.difficulty !== undefined ? (
              <span className="inline-flex items-center gap-1" title={'难度：' + DIFFICULTY_META[bookmark.difficulty].label + '（' + bookmark.difficulty + '/5）'}>
                <DifficultyMeter level={bookmark.difficulty} size="xs" />
                <span className="text-[10px] text-muted">{DIFFICULTY_META[bookmark.difficulty].label}</span>
              </span>
            ) : null}
            {done ? <Badge tone="success" icon={<Icon name="check" size={11} />}>已学</Badge> : null}
          </div>
          {bookmark.reason !== undefined ? <p className="mt-1 text-xs text-muted">{bookmark.reason}</p> : null}
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted">
            <span className="inline-flex items-center gap-1">
              <Icon name="signpost" size={11} />
              收藏于 {bookmark.originNodeId === undefined ? '入口/测量页' : (nodes[bookmark.originNodeId]?.label ?? '已不在图谱里的知识点')}
            </span>
            <span aria-hidden="true">·</span>
            <span>{agoLabel(bookmark.createdAt, now)}</span>
            {originGone ? <span className="text-warning">（那一页已不在本机，只能直接打开这个知识点）</span> : null}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="primary"
            icon={<Icon name="compass" size={14} />}
            loading={busyId === bookmark.id}
            disabled={busyId !== null && busyId !== bookmark.id}
            onClick={() => void startLearning(bookmark)}
            aria-label={'开始学 ' + bookmark.label}
          >
            开始学
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<Icon name="corner-up-left" size={14} />}
            onClick={() => backToOrigin(bookmark)}
            disabled={originGone && bookmark.originViewId === undefined}
            title="回到收藏这条书签时正在读的那一页，剩下的候选还在原地"
            aria-label={'回到收藏 ' + bookmark.label + ' 时那一页'}
          >
            回到收藏处
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<Icon name={done ? 'repeat' : 'check'} size={14} />}
            onClick={() => setStatus(bookmark.id, done ? 'pending' : 'done')}
            aria-label={done ? '把 ' + bookmark.label + ' 标回待学' : '把 ' + bookmark.label + ' 标为已学'}
          >
            {done ? '标回待学' : '标为已学'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<Icon name="trash" size={14} />}
            onClick={() => drop(bookmark)}
            aria-label={'移除书签 ' + bookmark.label}
            title="移除这条书签（不会动学习记录）"
          >
            移除
          </Button>
        </div>
      </li>
    );
  };

  return (
    <div>
      <PageHeader
        eyebrow="谱系"
        title="书签"
        subtitle="想学但还没学的知识点先插在这里，按 Alt+B 随时回到这一页。每条都记着你是在哪一页收藏的——学完一个，点「回到收藏处」就回到当时那一页，剩下的候选还在原地等着。"
        actions={
          <div className="flex items-center gap-2">
            <Badge tone="accent" icon={<Icon name="bookmark-plus" size={12} />}>待学 {pendingTotal}</Badge>
            <Badge tone="success" icon={<Icon name="bookmark-check" size={12} />}>已学 {doneTotal}</Badge>
          </div>
        }
      />

      {error ? (
        <div className="mb-4 rounded-md border border-danger/30 bg-danger-soft px-4 py-2.5 text-sm text-danger" role="alert">{error}</div>
      ) : null}
      {note ? (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-md border border-line bg-sunken px-4 py-2.5 text-sm text-ink-soft" role="status">
          <Icon name="info" size={14} className="text-accent" />
          <span className="min-w-0 flex-1">{note}</span>
          {removed !== null ? <Button size="sm" variant="secondary" icon={<Icon name="repeat" size={13} />} onClick={undoDrop}>撤销</Button> : null}
        </div>
      ) : null}

      {bookmarks.length === 0 ? (
        <EmptyState
          icon="bookmark-plus"
          title="书签还是空的"
          description="在候选卡上点书签图标（或按 Shift+1…9）先存起来，正文里的关键词胶囊、标题旁的书签按钮也能收；按 Alt+B 随时回到这里。收藏不建节点、不烧 token，点开才生成。"
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="primary" icon={<Icon name="signpost" size={15} />} onClick={() => navigate('/entry')}>去入口开始</Button>
              <Button variant="secondary" icon={<Icon name="map" size={15} />} onClick={() => navigate('/tree')}>看知识树</Button>
            </div>
          }
        />
      ) : (
        <>
          <Card flush className="mb-4 flex flex-wrap items-center gap-3 p-3">
            <div className="relative min-w-52 flex-1">
              <Icon name="search" size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <TextInput
                className="h-9 pl-9"
                placeholder="搜索书签"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="搜索书签"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="按状态筛选书签">
              <Chip selected={filter === 'pending'} onClick={() => setFilter('pending')}>待学（{pendingTotal}）</Chip>
              <Chip selected={filter === 'done'} onClick={() => setFilter('done')}>已学（{doneTotal}）</Chip>
              <Chip selected={filter === 'all'} onClick={() => setFilter('all')}>全部（{bookmarks.length}）</Chip>
            </div>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="排列方式">
              <Chip selected={grouped} onClick={() => setGrouped(true)} icon={<Icon name="signpost" size={13} />}>按收藏位置</Chip>
              <Chip selected={!grouped} onClick={() => setGrouped(false)} icon={<Icon name="layers" size={13} />}>按时间</Chip>
            </div>
            <span className="ml-auto text-[11px] text-muted">共 {visible.length} 条</span>
          </Card>

          {visible.length === 0 ? (
            <Card flush className="p-6 text-center text-sm text-muted">
              {query.trim() !== '' ? '没有匹配的书签，换个关键词试试。' : filter === 'pending' ? '待学清单空了——想学的都学过了。切到「已学」可以回看，或标回待学重学一遍。' : '还没有已学的书签。'}
            </Card>
          ) : grouped ? (
            <div className="space-y-4">
              {groups.map((group) => (
                <Card key={group.originNodeId ?? '__none__'} className="p-4">
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    <span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent-soft text-accent-hover">
                      <Icon name="signpost" size={13} />
                    </span>
                    <h2 className="text-base font-semibold text-ink">收藏于 {group.originLabel}</h2>
                    <Badge tone="outline">{group.bookmarks.length} 条</Badge>
                    {group.originNodeId !== undefined && nodes[group.originNodeId] !== undefined ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="ml-auto"
                        icon={<Icon name="corner-up-left" size={14} />}
                        onClick={() => backToOrigin(group.bookmarks[0]!)}
                        aria-label={'回到 ' + group.originLabel + ' 这一页'}
                      >
                        回到这一页
                      </Button>
                    ) : null}
                  </div>
                  <ul className="space-y-3">{group.bookmarks.map(row)}</ul>
                </Card>
              ))}
            </div>
          ) : (
            <Card className="p-4">
              <ul className="space-y-3">{visible.map(row)}</ul>
            </Card>
          )}

          <p className="mt-4 text-[11px] leading-5 text-muted">
            打开某个知识点后，对应书签会自动标为「已学」（可手动标回待学）。收藏只是记下意图：不建节点、不烧 token、不改学习记录；
            「回到收藏处」也只退视图，不会回滚你的掌握度与证据。书签随导出文件一起走，导入时按概念去重合并。
          </p>
        </>
      )}
    </div>
  );
}
