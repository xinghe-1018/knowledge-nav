import { lazy, type ComponentType } from 'react';
import { Navigate, createBrowserRouter } from 'react-router-dom';
import { AppLayout } from '@/App';

// 路由级代码分割：每页独立 chunk，知识树（React Flow + elkjs，最重）只在进入 /tree 时加载。
// 构建换 chunk 后，开着的旧标签页懒加载会 404（用户实测「设置进不去」）：失败时整页重载一次拿新 index。
const CHUNK_RELOAD_FLAG = 'kn-chunk-reload';
function lazyPage(load: () => Promise<{ default: ComponentType }>) {
  return lazy(() =>
    load().catch((error: unknown) => {
      if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(CHUNK_RELOAD_FLAG) !== '1') {
        sessionStorage.setItem(CHUNK_RELOAD_FLAG, '1');
        window.location.reload();
      }
      throw error;
    }),
  );
}
const EntryPage = lazyPage(() => import('@/pages/EntryPage').then((m) => ({ default: m.EntryPage })));
const OnboardingPage = lazyPage(() => import('@/pages/OnboardingPage').then((m) => ({ default: m.OnboardingPage })));
const QuizPage = lazyPage(() => import('@/pages/QuizPage').then((m) => ({ default: m.QuizPage })));
const NodePage = lazyPage(() => import('@/pages/NodePage').then((m) => ({ default: m.NodePage })));
const TermPage = lazyPage(() => import('@/pages/TermPage').then((m) => ({ default: m.TermPage })));
const TreePage = lazyPage(() => import('@/pages/TreePage').then((m) => ({ default: m.TreePage })));
const SettingsPage = lazyPage(() => import('@/pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const NotFoundPage = lazyPage(() => import('@/pages/NotFoundPage').then((m) => ({ default: m.NotFoundPage })));
const MistakesPage = lazyPage(() => import('@/pages/MistakesPage').then((m) => ({ default: m.MistakesPage })));
const TermsPage = lazyPage(() => import('@/pages/TermsPage').then((m) => ({ default: m.TermsPage })));
const BookmarksPage = lazyPage(() => import('@/pages/BookmarksPage').then((m) => ({ default: m.BookmarksPage })));

export const router = createBrowserRouter([
  {
    path: '/',
    element: <AppLayout />,
    children: [
      { index: true, element: <Navigate to="/entry" replace /> },
      { path: 'entry', element: <EntryPage /> },
      { path: 'onboarding', element: <OnboardingPage /> },
      { path: 'quiz', element: <QuizPage /> },
      { path: 'node/:id', element: <NodePage /> },
      { path: 'term/:key', element: <TermPage /> },
      { path: 'tree', element: <TreePage /> },
      { path: 'terms', element: <TermsPage /> },
      { path: 'bookmarks', element: <BookmarksPage /> },
      { path: 'settings', element: <SettingsPage /> },
      { path: 'mistakes', element: <MistakesPage /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]);
