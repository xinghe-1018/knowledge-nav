/**
 * 检查更新（M8.3）的稳定入口。
 * 实现放在 ./update/checkUpdate.ts；OUTLINE-NEXT 与共享件表引用的是这个路径，
 * 所以这里只做转出，避免两处契约各写一套。
 */
export {
  checkUpdate,
  compareVersions,
  detectChannel,
  parseGitHubRelease,
  parseNpmLatest,
  peekCachedUpdate,
  resetUpdateCache,
  GITHUB_RELEASES_LATEST_URL,
  NPM_LATEST_URL,
  NPM_PACKAGE_URL,
  RELEASE_PAGE_URL,
} from '@/services/update/checkUpdate';
export type {
  ReleaseInfo,
  UpdateChannel,
  UpdateCheckOptions,
  UpdateResult,
  UpdateStatus,
} from '@/services/update/checkUpdate';
