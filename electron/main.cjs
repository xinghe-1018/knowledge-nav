'use strict';
// 知识导航 · Electron 外壳（方案 A：不碰 src，用内置本地服务托管 dist）
// 浏览器版与桌面版是两套独立数据目录；迁移用「设置 → 导出 / 导入」。
const { app, BrowserWindow, Menu, dialog, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');

const APP_NAME = '知识导航';
const APP_ID = 'com.xinghe1018.knowledge-nav';
const PORT = Number(process.env.KN_PORT || 4173);
const ROOT = path.join(__dirname, '..');
const DIST_DIR = path.join(ROOT, 'dist');
const HOME_URL = 'https://github.com/xinghe-1018/knowledge-nav';
// 检查更新（M8.3）：桌面菜单与设置页「关于」指向同一个 Release 页，只打开网页，不自动下载/安装。
const RELEASE_PAGE_URL = 'https://github.com/xinghe-1018/knowledge-nav/releases/latest';

app.setAppUserModelId(APP_ID);
// 数据目录用 ASCII 名，避免中文路径在个别 Windows 环境下的编码坑
app.setPath('userData', path.join(app.getPath('appData'), 'knowledge-nav-desktop'));

let mainWindow = null;
let serverHandle = null;

/** 端口上跑的是不是我们自己的服务（浏览器启动器或另一个实例）。 */
function healthCheck(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/__health', timeout: 900 }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try {
          resolve(res.statusCode === 200 && JSON.parse(body).app === 'knowledge-nav');
        } catch {
          resolve(false);
        }
      });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

async function ensureServer() {
  if (await healthCheck(PORT)) {
    // 浏览器启动器已经在跑同一个服务：直接复用，退出时不关它
    return { url: 'http://127.0.0.1:' + PORT + '/', reused: true, close: async () => {} };
  }
  const serveUrl = pathToFileURL(path.join(ROOT, 'launcher', 'serve.mjs')).href;
  const { startServer } = await import(serveUrl);
  const handle = await startServer({ root: ROOT, port: PORT, distDir: DIST_DIR });
  return handle;
}

function createWindow(url) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1000,
    minHeight: 680,
    title: APP_NAME,
    backgroundColor: '#FAF7EF',
    icon: path.join(ROOT, 'launcher', 'icon.ico'),
    autoHideMenuBar: false,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });

  // 站内导航留在窗口里，外链交给系统浏览器
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith(url)) return { action: 'allow' };
    if (/^https?:/i.test(target)) void shell.openExternal(target);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, target) => {
    if (target.startsWith(url)) return;
    event.preventDefault();
    if (/^https?:/i.test(target)) void shell.openExternal(target);
  });

  void mainWindow.loadURL(url);
  if (!app.isPackaged) mainWindow.webContents.openDevTools({ mode: 'detach' });
}

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'forceReload', label: '强制重新加载' },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
    { role: 'editMenu', label: '编辑' },
    {
      label: '视图',
      submenu: [
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        { label: '检查更新…', click: () => { void shell.openExternal(RELEASE_PAGE_URL); } },
        { type: 'separator' },
        { label: '打开数据目录', click: () => { void shell.openPath(app.getPath('userData')); } },
        { label: '项目主页', click: () => { void shell.openExternal(HOME_URL); } },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    buildMenu();

    if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
      dialog.showErrorBox('缺少页面文件', '没有找到 dist/index.html。开发时请先在项目目录运行 npm run build，再用 npm run app 启动。');
      app.quit();
      return;
    }

    try {
      serverHandle = await ensureServer();
    } catch (error) {
      if (error && error.code === 'EADDRINUSE') {
        dialog.showErrorBox(
          '端口 ' + PORT + ' 被占用',
          '知识导航需要在本机 ' + PORT + ' 端口起一个只监听 127.0.0.1 的服务。\n\n' +
            '当前端口被其他程序占用。换端口会让学习数据换一份（数据按地址隔离），所以请先关掉占用 ' + PORT + ' 的程序再打开。',
        );
      } else {
        dialog.showErrorBox('启动失败', String((error && error.message) || error));
      }
      app.quit();
      return;
    }

    createWindow(serverHandle.url);
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('will-quit', () => {
    if (serverHandle && !serverHandle.reused) void serverHandle.close();
  });
}
