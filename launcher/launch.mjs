#!/usr/bin/env node
// knowledge-nav 启动器：检查依赖 → 按需构建 → 起本地服务 → 打开浏览器。
// 用法：node launcher/launch.mjs [--port 4173] [--no-open] [--rebuild]
// 环境变量：KN_PORT / KN_NO_OPEN=1 / KN_BUILD=auto|always|never
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const argv = process.argv.slice(2);
const argPort = Number(argv[argv.indexOf('--port') + 1]);
// 端口固定为 4173：IndexedDB 按 origin（含端口）隔离，换端口会看不到原来的学习数据。
const port = argv.includes('--port') && Number.isFinite(argPort) ? argPort : Number(process.env.KN_PORT ?? 4173);
const customPort = port !== 4173;
const noOpen = argv.includes('--no-open') || process.env.KN_NO_OPEN === '1';
const buildMode = argv.includes('--rebuild') ? 'always' : (process.env.KN_BUILD ?? 'auto');

const t0 = Date.now();
const step = (text) => console.log('[knowledge-nav] ' + text);
const elapsed = () => ((Date.now() - t0) / 1000).toFixed(1) + 's';

function run(command, args) {
  step('$ ' + command + ' ' + args.join(' '));
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(command + ' 退出码 ' + result.status);
}

const lockPath = path.join(root, '.launcher', 'launch.lock');

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 同一时间只允许一个启动流程（避免双击两次并发 npm install / build）。返回释放函数，拿不到锁返回 null。 */
function acquireLock() {
  // 装在只读位置时无法落锁：降级为不锁，不阻断启动
  const releaseNothing = () => {};
  try {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  } catch {
    return releaseNothing;
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(lockPath, String(process.pid), { flag: 'wx' });
      const release = () => {
        try {
          if (fs.readFileSync(lockPath, 'utf8') === String(process.pid)) fs.rmSync(lockPath, { force: true });
        } catch {
          /* 已被清理 */
        }
      };
      process.on('exit', release);
      return release;
    } catch (error) {
      if (error?.code !== 'EEXIST') return releaseNothing;
      const holder = Number(fs.readFileSync(lockPath, 'utf8').trim());
      if (holder && pidAlive(holder)) return null;
      fs.rmSync(lockPath, { force: true });
    }
  }
  return null;
}

function newestMtime(targets) {
  let newest = 0;
  const walk = (file) => {
    const stat = fs.statSync(file);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file)) walk(path.join(file, name));
      return;
    }
    if (stat.mtimeMs > newest) newest = stat.mtimeMs;
  };
  for (const target of targets) if (fs.existsSync(target)) walk(target);
  return newest;
}

/** 从 npm 装下来的发行版：没有源码树，只有预构建好的 dist。这种形态不能也不需要 npm install / build。 */
const isPrebuiltDistribution = !fs.existsSync(path.join(root, 'src')) && fs.existsSync(path.join(root, 'dist', 'index.html'));

function needsInstall() {
  if (isPrebuiltDistribution) return false;
  const marker = path.join(root, 'node_modules', '.package-lock.json');
  if (!fs.existsSync(path.join(root, 'node_modules', 'vite'))) return true;
  if (!fs.existsSync(marker)) return false;
  return fs.statSync(path.join(root, 'package-lock.json')).mtimeMs > fs.statSync(marker).mtimeMs;
}

function needsBuild() {
  if (isPrebuiltDistribution) return false;
  if (buildMode === 'always') return true;
  if (buildMode === 'never') return false;
  const distIndex = path.join(root, 'dist', 'index.html');
  if (!fs.existsSync(distIndex)) return true;
  const sources = [
    path.join(root, 'src'),
    path.join(root, 'index.html'),
    path.join(root, 'vite.config.ts'),
    path.join(root, 'tsconfig.json'),
    path.join(root, 'package.json'),
  ];
  return newestMtime(sources) > fs.statSync(distIndex).mtimeMs;
}

async function isRunning(targetPort) {
  try {
    const res = await fetch('http://127.0.0.1:' + targetPort + '/__health', { signal: AbortSignal.timeout(900) });
    return res.ok;
  } catch {
    return false;
  }
}

function openBrowser(url) {
  if (noOpen) {
    step('已跳过自动打开浏览器（--no-open / KN_NO_OPEN=1）');
    return;
  }
  if (process.platform === 'win32') {
    spawn('cmd.exe', ['/c', 'start', '', url], { stdio: 'ignore', windowsHide: true, detached: true }).unref();
  } else if (process.platform === 'darwin') {
    spawn('open', [url], { stdio: 'ignore', detached: true }).unref();
  } else {
    spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref();
  }
  step('已在浏览器打开 ' + url);
}

async function main() {
  const url = 'http://127.0.0.1:' + port + '/';
  if (await isRunning(port)) {
    step('服务已经在运行：' + url);
    openBrowser(url);
    return;
  }

  const release = acquireLock();
  if (!release) {
    step('另一个启动流程正在准备中，等它把服务起来…');
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (await isRunning(port)) {
        openBrowser(url);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error('已有另一个启动流程在运行，但它没有在本机起服务（日志：.launcher/last-run.log）');
  }

  if (needsInstall()) {
    step('首次运行（或依赖有更新），安装依赖，可能需要几分钟…');
    run('npm', ['install', '--no-audit', '--no-fund']);
    step('依赖安装完成（' + elapsed() + '）');
  }

  if (isPrebuiltDistribution) {
    step('使用发布包自带的预构建 dist（无需安装依赖与构建）');
  }

  if (needsBuild()) {
    step('构建生产版本（tsc + vite build）…');
    run('npm', ['run', 'build']);
    step('构建完成（' + elapsed() + '）');
  } else {
    step('dist 已是最新，跳过构建');
  }

  if (customPort) {
    step('注意：用了自定义端口 ' + port + '。学习数据按「协议 + 主机 + 端口」隔离，这个地址下是另一份数据；要回原来的数据请用默认端口 4173。');
  }

  const { startServer } = await import(pathToFileURL(path.join(root, 'launcher', 'serve.mjs')).href);
  let app;
  try {
    app = await startServer({ root, port, distDir: path.join(root, 'dist') });
  } catch (error) {
    if (error?.code === 'EADDRINUSE') {
      throw new Error(
        '端口 ' + port + ' 已被其他程序占用。启动器不会自动换端口——换端口会另起一份本地数据，看不到原来的知识树。' +
          '请先关掉占用该端口的程序再启动；确实要换端口时加 --port，但那个地址下是另一份数据。',
      );
    }
    throw error;
  }
  release();
  step('服务已启动：' + app.url + '  （关闭这个窗口即停止）');
  openBrowser(app.url);

  const shutdown = async (signal) => {
    step('收到 ' + signal + '，正在停止服务…');
    await app.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error('[knowledge-nav] 启动失败：' + (error instanceof Error ? error.message : String(error)));
  if (error instanceof Error && error.stack) console.error(error.stack);
  process.exit(1);
});
