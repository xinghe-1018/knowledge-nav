import type { ExportBundle } from '@/types';
import type { SaveResult } from '@/services/fileTarget';

/** 千位缩写（成本卡用）：1234 → 1.2K。 */
export function fmt(n: number): string {
  return n < 1000 ? String(n) : (n / 1000).toFixed(1) + 'K';
}

/** 导出/导入对话框里的各项条数。 */
export function countOf(bundle: Pick<ExportBundle, 'nodes' | 'edges' | 'states' | 'batches' | 'quizSessions' | 'selfReports' | 'bookmarks'>) {
  return {
    nodes: bundle.nodes.length,
    edges: bundle.edges.length,
    states: bundle.states.length,
    batches: bundle.batches.length,
    quizSessions: bundle.quizSessions.length,
    selfReports: bundle.selfReports.length,
    bookmarks: bundle.bookmarks?.length ?? 0,
  };
}

/** 保存回执的中文说明（默认文件夹 / 本次位置 / 下载目录三种）。 */
export function describeSave(result: SaveResult, filename: string): string {
  if (result.where === 'directory') return '已保存到默认文件夹「' + (result.target ?? '') + '」/' + filename;
  if (result.where === 'picker') return result.error ? '已取消保存' : '已保存到 ' + (result.target ?? filename);
  return '已下载 ' + filename;
}
