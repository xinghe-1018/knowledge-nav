import { Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useSettingsStore } from '@/stores/settingsStore';
import { useViewStore } from '@/stores/viewStore';
import { pendingCount, useBookmarkStore } from '@/stores/bookmarkStore';
import { Icon, type IconName } from '@/components/ui/Icon';
import { Badge } from '@/components/ui/Badge';
import { LoadingState } from '@/components/ui/StateViews';
import { PlayerBadge } from '@/components/PlayerBadge';
import { initializeBackend, type BackendHandle } from '@/services/backend';
import { isOffline, subscribeOffline } from '@/services/offline';
import { routeForEntry, useViewStackSync } from '@/lib/appNav';
import { AssistantBall } from '@/components/assistant/AssistantBall';
import { AssistantWindow } from '@/components/assistant/AssistantWindow';
import { useAssistantStore } from '@/stores/assistantStore';
import { installAssistantResponder, uninstallAssistantResponder } from '@/services/assistant/assistantGateway';
import { MOTION, useReducedMotion } from '@/lib/motion';

const NAV: ReadonlyArray<{ to: string; label: string; icon: IconName }> = [
  { to: '/entry', label: '入口', icon: 'signpost' },
  { to: '/tree', label: '知识树', icon: 'map' },
  { to: '/bookmarks', label: '书签', icon: 'bookmark-plus' },
  { to: '/terms', label: '术语库', icon: 'bookmark' },
  { to: '/mistakes', label: '错题本', icon: 'chest' },
  { to: '/settings', label: '设置', icon: 'settings' },
];

function Wordmark() {
  return (
    <NavLink to="/entry" className="flex items-center gap-2.5 rounded-md" aria-label="知识导航 · 回到入口">
      <span className="sticker flex h-8 w-8 items-center justify-center rounded-full bg-teal text-on-solid"><Icon name="tent" size={16} /></span>
      <span className="flex flex-col leading-none">
        <span className="text-[15px] font-semibold tracking-tight text-ink">知识导航</span>
        <span className="mt-0.5 text-[10px] uppercase tracking-[0.14em] text-muted">Knowledge Navigator</span>
      </span>
    </NavLink>
  );
}

/**
 * 全局布局：启动装配 + 导航 + mock/真模型徽章 + 离线提示。
 * 顶栏不放 token/缓存消耗（m11613 图二：太拥挤）——累计消耗与命中率只在设置 → 成本卡。
 * 页脚（「纯前端 · 无后端…」与版本号）已按用户 m07543 删除：底部不再挂小字。
 *
 * 启动只做一次 initializeBackend()（M4）：恢复工作副本 → 开自动保存（write-through）→ 监听网络；
 * 恢复出视图栈且用户停在入口时，自动回到上次的视图（不抢深链）。
 * 路由 ↔ 视图栈同步在 useViewStackSync 里完成（H6：回退只退视图）。
 */
export function AppLayout() {
  useEffect(() => {
    // 懒加载失败自愈重载成功后清旗标，避免下次真错误被误判成「已重载过」
    try { sessionStorage.removeItem('kn-chunk-reload'); } catch { /* ignore */ }
  }, []);
  const mockMode = useSettingsStore((s) => s.mockMode);
  const theme = useSettingsStore((s) => s.theme);
  // 待学书签条数：钻下去之后「我之前想学哪几个」就靠这个计数提醒（m09891）
  const bookmarkCount = useBookmarkStore((s) => pendingCount(s.bookmarks));
  const navigate = useNavigate();
  const location = useLocation();
  const reducedMotion = useReducedMotion();
  const [offline, setOffline] = useState(() => isOffline());
  const [booted, setBooted] = useState(false);
  const handleRef = useRef<BackendHandle | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const routeAnimation = useRef<Animation | null>(null);
  const lastRoute = useRef(location.pathname);

  useViewStackSync();

  // A route change has already mounted the new page: a brief opacity arrival explains it
  // without replacing the tree, resetting scroll/state, or boxing fixed dialogs in a transform.
  useLayoutEffect(() => {
    if (lastRoute.current === location.pathname) return;
    lastRoute.current = location.pathname;
    const main = mainRef.current;
    if (main === null || reducedMotion || typeof main.animate !== 'function') return;
    routeAnimation.current?.cancel();
    const animation = main.animate(
      [{ opacity: 0.78 }, { opacity: 1 }],
      { duration: MOTION.base, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
    );
    routeAnimation.current = animation;
    return () => animation.cancel();
  }, [location.pathname, reducedMotion]);

  // 主题只落一个 data-theme 属性：调色板在 index.css 里整套覆盖，组件不需要知道当前是什么主题。
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // 全局组合键（§5.3）：Alt+Q 开关随身问答（输入框里也允许，组合键不抢单字母快捷键）；
  // Alt+B 打开书签页（m11613：书签可能很多，要一个随时能回去的键）。
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key === 'q') {
        event.preventDefault();
        const assistant = useAssistantStore.getState();
        assistant.setOpen(!assistant.open);
        return;
      }
      if (key !== 'b') return;
      // 编辑中不抢（输入法/输入框里 Alt+B 有自己的含义）；其余位置拦掉浏览器自带的「书签」菜单
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
      event.preventDefault();
      navigate('/bookmarks');
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [navigate]);

  // 随身问答（M9）：把真实 T12 调用挂到 store 上；卸载时恢复内置 mock 回答器。
  useEffect(() => {
    installAssistantResponder();
    return () => uninstallAssistantResponder();
  }, []);

  useEffect(() => {
    let cancelled = false;
    initializeBackend()
      .then((handle) => {
        if (cancelled) { handle.dispose(); return; }
        handleRef.current = handle;
        setBooted(true);
        const stack = useViewStore.getState().stack;
        const top = stack[stack.length - 1];
        // 只在「用户停在入口」且恢复出了更深视图时自动续学；深链/主动导航不抢
        if (handle.restored && top !== undefined && top.type !== 'entry' && window.location.pathname === '/entry') {
          navigate(routeForEntry(top), { replace: true });
        }
      })
      .catch((caught: unknown) => {
        // 恢复失败不阻断：仍可用，只是没有上次的工作副本
        console.error('[backend] 初始化失败：', caught);
        if (!cancelled) setBooted(true);
      });
    const unsubscribe = subscribeOffline(setOffline);
    return () => {
      cancelled = true;
      unsubscribe();
      handleRef.current?.dispose();
      handleRef.current = null;
    };
  }, [navigate]);

  return (
    <div className="flex min-h-screen flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:text-on-solid"
      >
        跳到主内容
      </a>
      {/*
        顶栏是 sticky 悬浮胶囊（top-3）。外面必须再包一层「与页面同款的纸底横带」：
        否则滚动时正文会从胶囊上方那 12px 缝里露出来，再被视口上沿切掉半截字（用户 m04942 截图「漏字」）。
        横带背景用 .kn-topbar（纸底 + 同一套点阵，fixed 定位与 body 对齐），滚动内容到带子底下就被整条盖住。
      */}
      <header className="kn-topbar sticky top-0 z-30">
        <div className="mx-auto w-[min(72rem,calc(100%-1.5rem))] pb-1.5 pt-2 sm:pb-2 sm:pt-3">
          <div className="rounded-2xl border border-line bg-surface shadow-card sticker">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 sm:gap-x-5 sm:gap-y-3 sm:px-6 sm:py-3">
          <Wordmark />
          <PlayerBadge />
          <nav className="order-3 grid w-full grid-cols-3 gap-1 pb-0.5 sm:order-none sm:mx-0 sm:flex sm:w-auto sm:flex-1 sm:items-center sm:overflow-visible" aria-label="主导航">
            {NAV.map((link) => (
              <NavLink
                key={link.to}
                to={link.to}
                className={({ isActive }) =>
                  [
                    'inline-flex items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-sm transition-colors duration-[var(--motion-fast)] ease-out sm:justify-start sm:px-3',
                    isActive
                      ? 'bg-accent-soft font-medium text-accent-hover'
                      : 'text-muted hover:bg-sunken hover:text-ink',
                  ].join(' ')
                }
              >
                <Icon name={link.icon} size={15} />
                {link.label}
                {link.to === '/bookmarks' && bookmarkCount > 0 ? (
                  <span
                    key={bookmarkCount}
                    className="anim-pop ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-teal px-1 text-[10px] font-bold leading-none text-on-solid"
                    title={'还有 ' + bookmarkCount + ' 个想学的知识点没学'}
                    aria-label={'待学书签 ' + bookmarkCount + ' 条'}
                  >
                    {bookmarkCount}
                  </span>
                ) : null}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            <NavLink
              to="/settings"
              title="模型与成本设置"
              className="rounded-full pressable"
            >
              {mockMode ? (
                <Badge key="mock" tone="accent" icon={<span className="h-1.5 w-1.5 rounded-full bg-accent" />}>
                  mock 模式
                </Badge>
              ) : (
                <Badge key="real" tone="success" icon={<span className="h-1.5 w-1.5 rounded-full bg-success" />}>
                  真模型
                </Badge>
              )}
            </NavLink>
          </div>
            </div>
          </div>
        </div>
        {offline ? (
          <div className="anim-fade border-t border-warning/30 bg-warning-soft" role="status">
            <div className="mx-auto flex max-w-6xl items-center gap-2 px-4 py-1.5 text-xs text-warning sm:px-6">
              <Icon name="alert" size={13} />
              离线 / 生成不可用：已缓存内容仍可浏览与导出，新的生成请求会失败并自动降级。
            </div>
          </div>
        ) : null}
      </header>

      <main ref={mainRef} id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 pb-10 pt-3 sm:px-6 sm:pb-12 sm:pt-4">
        {/* 恢复完成前不渲染路由：深链 /node/:id 若先于工作副本恢复挂载，会把已缓存正文判成「节点不存在」。 */}
        {booted ? (
          <Suspense fallback={<LoadingState label="加载页面…" />}>
            <Outlet />
          </Suspense>
        ) : (
          <LoadingState label="正在恢复本机工作副本…" />
        )}
      </main>

      {/* 随身问答助手（M9）：悬浮球 + 非模态问答窗，都 portal 到 body / fixed 定位，不占布局。 */}
      <AssistantBall />
      <AssistantWindow />
    </div>
  );
}
