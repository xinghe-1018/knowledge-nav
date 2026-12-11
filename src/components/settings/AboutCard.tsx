import { useEffect, useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Badge } from '@/components/ui/Badge';
import { Toggle } from '@/components/ui/Field';
import { MarkdownView } from '@/components/ui/MarkdownView';
import { APP_VERSION } from '@/lib/constants';
import {
  NPM_PACKAGE_URL,
  RELEASE_PAGE_URL,
  checkUpdate,
  detectChannel,
  peekCachedUpdate,
  type UpdateResult,
} from '@/services/updateCheck';
import { useSettingsForm } from './useSettingsForm';

function when(ts: number): string {
  try {
    return new Date(ts).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return '未知时间';
  }
}

/**
 * 关于分组（M8.2 / M8.3）：版本号、渠道、检查更新三态（已是最新 / 发现新版 / 检查失败）、
 * 自动检查开关。只在用户点击（或用户自己开了「启动时自动检查」）时才发请求，
 * 请求不带任何用户数据，也不做自动下载。
 */
export function AboutCard() {
  const { settings, set, error } = useSettingsForm();
  const channel = detectChannel();
  const [result, setResult] = useState<UpdateResult | null>(() => peekCachedUpdate());
  const [checking, setChecking] = useState(false);

  const runCheck = async () => {
    setChecking(true);
    try {
      const next = await checkUpdate({ force: true });
      setResult(next);
    } finally {
      setChecking(false);
    }
  };

  // 用户打开「启动时自动检查更新」后的首次进入：静默查一次，失败也不打扰。
  useEffect(() => {
    if (!settings.updateAutoCheck) return;
    let alive = true;
    void checkUpdate().then((next) => { if (alive) setResult(next); }).catch(() => {});
    return () => { alive = false; };
  }, [settings.updateAutoCheck]);

  const release = result?.release;

  return (
    <Card>
      <h2 className="mb-1 flex items-center gap-2 text-base font-semibold"><Icon name="info" size={16} className="text-accent" />关于</h2>
      <p className="mb-4 text-sm leading-6 text-muted">
        knowledge-nav 是本机运行的知识导航小工具：数据只存在这个浏览器里，模型 key 也只存在本机。升级只换程序，不动你的学习数据。
      </p>

      <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-sunken/60 px-3 py-2.5">
        <span className="text-sm font-medium text-ink">当前版本 v{APP_VERSION}</span>
        <Badge tone="outline" icon={<Icon name="globe" size={12} />}>{channel === 'desktop' ? '桌面安装版' : '网页版'}</Badge>
        {result !== null ? <span className="text-xs text-muted">上次检查：{when(result.checkedAt)}</span> : <span className="text-xs text-muted">还没检查过</span>}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" loading={checking} icon={<Icon name="refresh" size={14} />} onClick={() => void runCheck()}>
          {checking ? '检查中…' : '检查更新'}
        </Button>
        <div className="flex items-center justify-between gap-3 rounded-md bg-sunken px-3 py-2">
          <p className="text-sm font-medium text-ink">启动时自动检查更新</p>
          <Toggle checked={settings.updateAutoCheck} onChange={(next) => set({ updateAutoCheck: next })} label="启动时自动检查更新" id="updateAutoCheck" />
        </div>
      </div>
      <p className="mt-2 text-xs leading-5 text-muted">
        自动检查默认关闭；打开后每次进入设置页会静默查一次（十分钟内不重复请求，失败不弹提示）。
      </p>
      {error !== null ? <p className="mt-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger" role="alert">{error}</p> : null}

      {result === null ? null : result.status === 'latest' ? (
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface px-3 py-2.5">
          <Badge tone="success" icon={<Icon name="check" size={12} />}>已是最新（v{result.current}）</Badge>
          {result.pendingInstaller && release !== undefined ? (
            <>
              <p className="basis-full text-xs leading-5 text-warning">{result.message ?? '上游已发布新版本，但安装包还没上传。'}</p>
              <a className="text-xs font-medium text-accent underline underline-offset-2" href={release.htmlUrl} target="_blank" rel="noreferrer">打开 Release 页</a>
            </>
          ) : null}
        </div>
      ) : result.status === 'available' && release !== undefined ? (
        <div className="mt-4 rounded-md border border-warning/50 bg-warning/5 px-3 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="warning" icon={<Icon name="sparkles" size={12} />}>发现新版本 v{release.version}</Badge>
            {release.publishedAt !== undefined ? <span className="text-xs text-muted">发布于 {release.publishedAt.slice(0, 10)}</span> : null}
            {channel === 'web' && result.npmVersion !== undefined && result.npmVersion !== release.version ? (
              <span className="text-xs text-muted">npm 上是 v{result.npmVersion}</span>
            ) : null}
          </div>
          {release.notes !== undefined && release.notes.trim().length > 0 ? (
            <div className="mt-2 max-h-56 overflow-auto rounded-md bg-surface/70 px-3 py-2 text-sm text-ink-soft">
              <MarkdownView content={release.notes} />
            </div>
          ) : null}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {channel === 'desktop' && release.installerUrl !== undefined ? (
              <a
                className="inline-flex items-center gap-1.5 rounded-full bg-accent px-3 py-1.5 text-sm font-medium text-surface"
                href={release.installerUrl}
                target="_blank"
                rel="noreferrer"
              >
                <Icon name="download" size={14} />下载安装包
              </a>
            ) : (
              <a
                className="inline-flex items-center gap-1.5 rounded-full bg-accent px-3 py-1.5 text-sm font-medium text-surface"
                href={NPM_PACKAGE_URL}
                target="_blank"
                rel="noreferrer"
              >
                <Icon name="external" size={14} />查看 npm 包
              </a>
            )}
            <a
              className="text-xs font-medium text-accent underline underline-offset-2"
              href={release.htmlUrl ?? RELEASE_PAGE_URL}
              target="_blank"
              rel="noreferrer"
            >
              打开 Release 页
            </a>
            <span className="text-xs text-muted">不会自动下载或安装，你自己决定什么时候换。</span>
          </div>
        </div>
      ) : result.status === 'error' ? (
        <div className="mt-4 rounded-md border border-danger/40 bg-danger/5 px-3 py-2.5">
          <p className="flex items-start gap-2 text-sm leading-6 text-danger"><Icon name="alert" size={14} className="mt-1 shrink-0" />{result.message ?? '检查失败，请稍后重试。'}</p>
          <Button size="sm" variant="ghost" className="mt-2" icon={<Icon name="refresh" size={14} />} onClick={() => void runCheck()}>重试</Button>
        </div>
      ) : null}

      <p className="mt-4 text-xs leading-5 text-muted">
        检查更新只向 GitHub / npm 发一个公开版本查询，不带任何用户数据；网页版与桌面版各看自己的来源（桌面看 Release 安装包，网页看 npm 版本）。
      </p>
    </Card>
  );
}
