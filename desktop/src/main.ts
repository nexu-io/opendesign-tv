import { API_ENV, desktopEnvironment } from '../../shared/api-environment.ts';
import { app, autoUpdater, BrowserWindow, Notification, dialog, ipcMain, Menu, nativeTheme, powerMonitor, shell, type BrowserWindowConstructorOptions, type MessageBoxOptions } from 'electron';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DesktopAppInfo, DesktopMenuAction, DesktopPlatform } from './preload.ts';
import { parseUiLocale, type UiLocale } from '../../shared/ui-preferences.ts';
import { isAllowedExternalUrl, isAllowedWebExternalUrl } from '../../shared/external-urls.ts';
import { createDesktopUpdates, createShutdown } from './updates.ts';
import { createUpdateTracking } from './updateTracking.ts';
import { guardCanvasLeave } from './canvasLeave.ts';
import { readPersistedDesktopPreferences, resolveDesktopStartupTheme } from './preferences.ts';
import { DesktopSidecarManager } from './sidecar.ts';

const __filename = fileURLToPath(import.meta.url);
const srcDir = path.dirname(__filename);

function normalizePlatform(raw: NodeJS.Platform = process.platform): DesktopPlatform {
  if (raw === 'darwin' || raw === 'win32') return raw;
  return 'linux';
}

const platform = normalizePlatform(process.platform);
const candidate = desktopEnvironment?.candidate;

// Pin the 0.1.0 profile before the singleton lock, session or updater can read it.
const profile = path.join(app.getPath('appData'), 'OpenTV');
const crashDumps = path.join(profile, 'Crashpad');
const logs = platform === 'darwin'
  ? path.join(app.getPath('home'), 'Library', 'Logs', 'OpenTV')
  : path.join(profile, 'logs');
// Recursive creation also prepares the profile on first launch.
mkdirSync(crashDumps, { recursive: true });
mkdirSync(logs, { recursive: true });
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.setPath('crashDumps', crashDumps);
app.setPath('logs', logs);

// Electron takes the macOS Keychain service and Linux password store name
// from app.name during PostCreateMainMessageLoop, before ready.
if (platform !== 'win32') app.setName('OpenTV');
if (platform === 'win32' && app.isPackaged) app.setAppUserModelId('io.opentv.desktop');

function resolveAppRoot(): string {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const packagedRoot = resourcesPath ? path.join(resourcesPath, 'app-server') : '';
  if (app.isPackaged && packagedRoot) {
    return packagedRoot;
  }
  return path.resolve(srcDir, '..', '..');
}

function resolveProjectsDir(): string {
  return process.env.OPENTV_PROJECTS_DIR?.trim() || path.join(os.homedir(), 'OpenTVProjects');
}

const singleLock = app.requestSingleInstanceLock();
if (!singleLock) {
  app.quit();
  process.exit(0);
}

const appRoot = resolveAppRoot();
const projectsDir = resolveProjectsDir();
const sidecar = new DesktopSidecarManager({
  appRoot,
  packaged: app.isPackaged,
  projectsDir,
  appVersion: app.getVersion(),
  isPackaged: app.isPackaged,
});

function readDesktopPreferences() {
  return readPersistedDesktopPreferences({ candidateHome: candidate?.home, apiEnv: API_ENV, appRoot, env: process.env });
}

// Match the renderer's first-run default before its preference sync is available.
const startupPreferences = readDesktopPreferences();
let nativeLocale: UiLocale = startupPreferences.locale ?? 'zh-CN';

function usesChinese(): boolean {
  return nativeLocale === 'system' ? app.getLocale().startsWith('zh') : nativeLocale === 'zh-CN';
}

let mainWindow: BrowserWindow | null = null;
let currentTheme: 'light' | 'dark' = 'dark';
let sidecarAppUrl: string | null = null;
let drainingBundles = false;
const pendingBundlePaths: string[] = [];

function isBundleFilePath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return lower.endsWith('.opendesign-tv.zip') || lower.endsWith('.opentv.zip');
}

function findBundleArg(argv: string[]): string | null {
  for (const arg of argv) {
    if (typeof arg !== 'string' || arg.startsWith('-')) continue;
    if (isBundleFilePath(arg) && existsSync(arg)) {
      return arg;
    }
  }
  return null;
}

const initialBundleArg = findBundleArg(process.argv.slice(1));
if (initialBundleArg) {
  pendingBundlePaths.push(initialBundleArg);
}

async function drainPendingBundleImports(): Promise<void> {
  if (drainingBundles || !sidecarAppUrl || !mainWindow || mainWindow.isDestroyed() || pendingBundlePaths.length === 0) {
    return;
  }
  drainingBundles = true;
  try {
    while (pendingBundlePaths.length > 0 && sidecarAppUrl && mainWindow && !mainWindow.isDestroyed()) {
      const filePath = pendingBundlePaths.shift()!;
      try {
        const bytes = await readFile(filePath);
        const res = await fetch(`${sidecarAppUrl}/api/projects/import?wait=1`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/zip' },
          body: new Uint8Array(bytes),
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const payload = (await res.json()) as {
          project?: { id?: string; activeCanvasId?: string };
          canvas?: { id?: string };
        };
        const projectId = payload.project?.id;
        if (projectId && mainWindow && !mainWindow.isDestroyed()) {
          const canvasId = payload.canvas?.id || payload.project?.activeCanvasId;
          const targetUrl = canvasId
            ? `${sidecarAppUrl}/projects/${encodeURIComponent(projectId)}/canvas/${encodeURIComponent(canvasId)}`
            : `${sidecarAppUrl}/projects/${encodeURIComponent(projectId)}/canvas`;
          const win = mainWindow;
          if (win.isMinimized()) win.restore();
          win.show();
          win.focus();
          if (afterCanvasSave) {
            void afterCanvasSave('reload', () => {
              if (!win.isDestroyed()) void win.loadURL(targetUrl);
            });
          } else {
            void win.loadURL(targetUrl);
          }
        }
      } catch (err) {
        const zh = usesChinese();
        dialog.showErrorBox(
          'OpenDesign TV',
          zh
            ? `导入项目包失败：${err instanceof Error ? err.message : String(err)}`
            : `Failed to import bundle: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  } finally {
    drainingBundles = false;
  }
}
// Installation errors can arrive after the sidecar has exited.
const updateTracking = app.isPackaged && !candidate
  ? createUpdateTracking(appRoot, app.getPath('userData'), app.getVersion())
  : undefined;
const shutdown = createShutdown(
  () => sidecar.stop(),
  () => app.quit(),
  () => dialog.showErrorBox('OpenDesign TV', usesChinese()
    ? '更新安装失败。OpenDesign TV 将退出，请重新打开应用后重试。'
    : 'Update installation failed. OpenDesign TV will quit. Reopen the app to try again.'),
  updateTracking && { ...updateTracking, staged: () => updates?.staged },
);

let afterCanvasSave: ReturnType<typeof guardCanvasLeave>;

async function confirmDiscard(win: BrowserWindow) {
  const zh = usesChinese();
  const result = await dialog.showMessageBox(win, {
    title: 'OpenDesign TV',
    type: 'info',
    message: zh ? '无法确认画布是否已保存' : 'Could not verify canvas saves',
    detail: zh ? '离开可能会丢失未保存的更改。' : 'Leaving may discard unsaved edits.',
    buttons: zh ? ['留下', '放弃并离开'] : ['Stay', 'Discard and leave'],
    defaultId: 0,
    cancelId: 0,
  });
  return result.response === 1;
}

function resolveDesktopIconPath(): string | undefined {
  const candidates = [
    path.resolve(srcDir, '..', 'build', 'icon.png'),
    path.resolve(appRoot, 'web', 'dist', 'icon-512.png'),
  ];
  return candidates.find((p) => existsSync(p));
}

function buildWindowOptions(preloadPath: string): BrowserWindowConstructorOptions {
  const backgroundColor = currentTheme === 'light' ? '#f7f7f8' : '#080808';
  const iconPath = resolveDesktopIconPath();
  const base: BrowserWindowConstructorOptions = {
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 620,
    show: false,
    title: 'OpenDesign TV',
    ...(iconPath ? { icon: iconPath } : {}),
    backgroundColor,
    webPreferences: {
      preload: preloadPath,
      ...(candidate ? { partition: 'persist:opentv-candidate-' + API_ENV } : {}),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  };

  if (platform === 'darwin') {
    return {
      ...base,
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 16, y: 14 },
    };
  }

  if (platform === 'win32') {
    return {
      ...base,
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: backgroundColor,
        symbolColor: currentTheme === 'light' ? '#111111' : '#f5f5f5',
        height: 40,
      },
    };
  }

  return base;
}

function dispatchMenuAction(action: DesktopMenuAction): void {
  if (action === 'reload-app' && mainWindow && !mainWindow.isDestroyed()) {
    const win = mainWindow;
    void afterCanvasSave('reload', () => win.webContents.reload());
    return;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    mainWindow.webContents.send('opentv:menu-action', action);
  }
}

let updates: ReturnType<typeof createDesktopUpdates>;

function sendUpdateStatus() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('opentv:update-checking', updates.manual);
  }
}

function checkForUpdates() {
  if (shutdown.active) return;
  if (updates.manual) return updates.check('manual');
  const check = updates.check('manual');
  sendUpdateStatus();
  return check.finally(sendUpdateStatus);
}

function registerIpc(): void {
  ipcMain.handle('opentv:check-for-updates', event => {
    const win = mainWindow;
    if (!win || win.isDestroyed() || event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame) return;
    return checkForUpdates();
  });

  if (candidate) {
    ipcMain.handle('opentv:switch-api-environment', async (event, next: unknown) => {
      const win = mainWindow;
      if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
          (next !== 'prod' && next !== 'test') || next === API_ENV || shutdown.active) return;
      const zh = usesChinese();
      const { response } = await dialog.showMessageBox(win, {
        title: 'OpenDesign TV',
        type: 'info',
        message: zh ? `切换到 ${next.toUpperCase()} 环境并重启？` : `Restart in ${next.toUpperCase()}?`,
        detail: (next === 'prod' ? (zh ? '生产环境会真实扣款。' : 'Production charges are real. ') : '') +
          (zh ? '运行中的任务会中断，重启后需要重新登录。' : 'Running tasks will stop. Sign in again after restart.'),
        buttons: zh ? ['取消', '切换并重启'] : ['Cancel', 'Switch and restart'],
        defaultId: 0, cancelId: 0,
      });
      if (response !== 1 || win !== mainWindow || shutdown.active) return;
      await afterCanvasSave('quit', () => {
        candidate.saveSelection(next);
        app.relaunch();
        win.hide();
        void shutdown.quit();
      });
    });
  }

  ipcMain.handle('opentv:select-folder', async () => {
    const parent = BrowserWindow.getFocusedWindow() ?? mainWindow;
    const zh = usesChinese();
    const options = {
      title: zh ? '连接本地 OpenDesign TV 文件夹' : 'Connect Local OpenDesign TV Folder',
      buttonLabel: zh ? '选择文件夹' : 'Select Folder',
      defaultPath: projectsDir,
      properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>,
    };
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0] ?? null;
  });

  ipcMain.handle('opentv:get-app-info', (): DesktopAppInfo => ({
    isDesktop: true,
    platform,
    arch: process.arch,
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron ?? '',
    chromeVersion: process.versions.chrome ?? '',
    nodeVersion: process.versions.node ?? '',
    isPackaged: app.isPackaged,
    projectsDir,
  }));

  ipcMain.handle('opentv:set-locale', (event, value: unknown) => {
    const win = mainWindow;
    if (!win || win.isDestroyed() || event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame) return;
    const next = parseUiLocale(value);
    if (!next || next !== value) return;
    nativeLocale = next;
    // Electron's system locale may already have changed since the last menu was built.
    if (usesChinese() !== menuUsesChinese) installMenu();
  });

  ipcMain.handle(
    'opentv:set-theme',
    (_event, theme: 'light' | 'dark', themeSource?: 'light' | 'dark' | 'system') => {
      if (themeSource === 'system') {
        // Restore OS theme tracking before reading shouldUseDarkColors so window chrome matches OS immediately.
        nativeTheme.themeSource = 'system';
        currentTheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
      } else {
        currentTheme = theme === 'light' ? 'light' : 'dark';
        nativeTheme.themeSource = currentTheme;
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        const bg = currentTheme === 'light' ? '#f7f7f8' : '#080808';
        try {
          mainWindow.setBackgroundColor(bg);
        } catch {
          // Ignore on unsupported Electron platforms.
        }
        if (platform === 'win32') {
          try {
            mainWindow.setTitleBarOverlay({
              color: bg,
              symbolColor: currentTheme === 'light' ? '#111111' : '#f5f5f5',
              height: 40,
            });
          } catch {
            // Ignore on unsupported Electron platforms.
          }
        }
      }
    },
  );

  ipcMain.handle('opentv:open-external', async (_event, url: string) => {
    if (!isAllowedExternalUrl(url)) {
      return { ok: false, error: 'Unsupported external URL protocol' };
    }
    try {
      await shell.openExternal(url);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('opentv:open-path', async (_event, targetPath: string) => {
    const err = await shell.openPath(targetPath);
    if (err) return { ok: false, error: err };
    return { ok: true };
  });

  ipcMain.handle('opentv:window-minimize', () => {
    mainWindow?.minimize();
  });

  ipcMain.handle('opentv:window-toggle-maximize', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });

  ipcMain.handle('opentv:window-close', () => {
    mainWindow?.close();
  });
}

// Preserve the passive restart command across locale changes, including with no open window.
let menuUpdateVersion: string | undefined;
let menuUsesChinese: boolean;
function installMenu(): void {
  const readyVersion = menuUpdateVersion;
  const zh = usesChinese();
  const checkItem = {
    label: zh ? '检查更新…' : 'Check for Updates…',
    enabled: app.isPackaged && !candidate,
    click: () => { void checkForUpdates()?.catch(() => {}); },
  };
  const template: Array<Record<string, unknown>> = [
    ...(platform === 'darwin'
      ? [{
          label: 'OpenDesign TV',
          submenu: [
            { role: 'about', label: zh ? '关于 OpenDesign TV' : 'About OpenDesign TV' },
            checkItem,
            ...(readyVersion ? [{
              label: zh ? `重启以安装 ${readyVersion}` : `Restart to Install ${readyVersion}`,
              click: () => {
                const staged = updates.staged;
                if (staged?.target === readyVersion) void restartAndInstall(staged.updater, readyVersion);
              },
            }] : []),
            { type: 'separator' },
            { label: zh ? '设置…' : 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => dispatchMenuAction('open-settings') },
            { type: 'separator' },
            { role: 'hide', label: zh ? '隐藏 OpenDesign TV' : 'Hide OpenDesign TV' },
            { role: 'hideOthers', label: zh ? '隐藏其他应用' : 'Hide Others' },
            { role: 'unhide', label: zh ? '全部显示' : 'Show All' },
            { type: 'separator' },
            { role: 'quit', label: zh ? '退出 OpenDesign TV' : 'Quit OpenDesign TV' },
          ],
        }]
      : []),
    {
      label: zh ? '文件' : 'File',
      submenu: [
        // On Windows/Linux the renderer checks focus and dialogs before handling these shortcuts.
        {
          label: zh ? '新建项目' : 'New Project',
          accelerator: 'CmdOrCtrl+N',
          registerAccelerator: platform === 'darwin',
          click: () => dispatchMenuAction('new-project'),
        },
        {
          label: zh ? '连接本地文件夹…' : 'Connect Local Folder…',
          accelerator: 'CmdOrCtrl+O',
          registerAccelerator: platform === 'darwin',
          click: () => dispatchMenuAction('link-folder'),
        },
        { type: 'separator' },
        ...(platform === 'darwin'
          ? [{ role: 'close', label: zh ? '关闭窗口' : 'Close Window' }]
          : [{ role: 'quit', label: zh ? '退出' : 'Quit' }]),
      ],
    },
    {
      label: zh ? '编辑' : 'Edit',
      submenu: [
        { role: 'undo', label: zh ? '撤销' : 'Undo' },
        { role: 'redo', label: zh ? '重做' : 'Redo' },
        { type: 'separator' },
        { role: 'cut', label: zh ? '剪切' : 'Cut' },
        { role: 'copy', label: zh ? '复制' : 'Copy' },
        { role: 'paste', label: zh ? '粘贴' : 'Paste' },
        { role: 'selectAll', label: zh ? '全选' : 'Select All' },
      ],
    },
    {
      label: zh ? '显示' : 'View',
      submenu: [
        { label: zh ? '重新加载' : 'Reload', accelerator: 'CmdOrCtrl+R', click: () => dispatchMenuAction('reload-app') },
        { role: 'toggleDevTools', label: zh ? '切换开发者工具' : 'Toggle Developer Tools' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: zh ? '切换全屏' : 'Toggle Full Screen' },
      ],
    },
    ...(platform === 'darwin' ? [{
      role: 'windowMenu',
      label: zh ? '窗口' : 'Window',
      submenu: [
        { role: 'minimize', label: zh ? '最小化' : 'Minimize' },
        { role: 'zoom', label: zh ? '缩放' : 'Zoom' },
        { type: 'separator' },
        { role: 'front', label: zh ? '前置全部窗口' : 'Bring All to Front' },
      ],
    }] : []),
    // Windows uses a hidden title bar with an overlay. Settings exposes About & Updates.
    ...(platform === 'linux' ? [{ label: zh ? '帮助' : 'Help', submenu: [checkItem] }] : []),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  menuUsesChinese = zh;
}

async function openMainWindow(preferences = readDesktopPreferences()): Promise<void> {
  const preloadPath = path.join(srcDir, 'preload.cjs');
  const started = await sidecar.start();
  sidecarAppUrl = started.appUrl;

  const savedTheme = preferences.theme;
  if (savedTheme === 'system' || savedTheme === undefined) {
    // Set themeSource to 'system' before sampling shouldUseDarkColors so reopened windows reflect live OS theme.
    nativeTheme.themeSource = 'system';
  }
  const startupTheme = resolveDesktopStartupTheme(
    savedTheme,
    Boolean(nativeTheme.shouldUseDarkColors),
  );
  currentTheme = startupTheme.resolved;
  nativeTheme.themeSource = startupTheme.themeSource;

  const win = new BrowserWindow(buildWindowOptions(preloadPath));
  const uiOrigin = new URL(started.appUrl).origin;
  win.webContents.on('will-navigate', event => {
    if (new URL(event.url).origin !== uiOrigin) event.preventDefault();
  });
  mainWindow = win;
  win.webContents.on('did-finish-load', sendUpdateStatus);
  void win.webContents.setVisualZoomLevelLimits(1, 1);

  win.once('ready-to-show', () => {
    win.show();
    if (platform === 'darwin' && typeof win.setWindowButtonPosition === 'function') {
      try {
        win.setWindowButtonPosition({ x: 16, y: 14 });
      } catch {
        // Ignore on unsupported Electron states.
      }
    }
  });

  afterCanvasSave = guardCanvasLeave(win, () => shutdown.active, () => confirmDiscard(win));

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedWebExternalUrl(url)) {
      void shell.openExternal(url).catch(() => undefined);
    }
    return { action: 'deny' };
  });

  await win.loadURL(started.appUrl);
  void drainPendingBundleImports();
}

app.on('open-file', (event, filePath) => {
  if (!isBundleFilePath(filePath) || !existsSync(filePath)) return;
  event.preventDefault();
  pendingBundlePaths.push(filePath);
  if (app.isReady()) {
    if (!mainWindow) void openMainWindow();
    else void drainPendingBundleImports();
  }
});

function focusMainWindow(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  const wasMinimized = win.isMinimized();
  const applyFocus = () => {
    if (win.isDestroyed()) return;
    if (platform === 'darwin') {
      app.focus?.({ steal: true });
    }
    if (!win.isVisible()) win.show();
    if (typeof win.moveTop === 'function') win.moveTop();
    win.focus();
    win.webContents.focus?.();
  };
  if (wasMinimized) {
    win.once('restore', () => {
      applyFocus();
    });
    win.restore();
    applyFocus();
    if (platform === 'darwin') {
      // macOS deminiaturize animation can settle after restore() returns and drop key window focus.
      setTimeout(() => applyFocus(), 150);
    }
    return;
  }
  applyFocus();
}

app.on('second-instance', (_event, argv) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    focusMainWindow(mainWindow);
  }
  const bundleArg = findBundleArg(argv);
  if (bundleArg) {
    pendingBundlePaths.push(bundleArg);
    void drainPendingBundleImports();
  }
});

app.on('window-all-closed', () => {
  if (platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (shutdown.active) return;
  if (!mainWindow && app.isReady()) {
    void openMainWindow();
  } else if (mainWindow && !mainWindow.isDestroyed()) {
    focusMainWindow(mainWindow);
  }
});

app.on('before-quit', event => {
  if (!mainWindow || mainWindow.isDestroyed() || shutdown.active) return shutdown.beforeQuit(event);
  event.preventDefault();
  const win = mainWindow;
  void afterCanvasSave('quit', () => {
    win.hide();
    shutdown.beforeQuit(event);
  });
});

const restartAndInstall: typeof shutdown.restartAndInstall = async (updater, version) => {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return shutdown.restartAndInstall(updater, version);
  await afterCanvasSave('quit', () => {
    win.hide();
    void shutdown.restartAndInstall(updater, version);
  });
};

function createUpdates() {
  // The macOS application menu remains available after closing the last window.
  function show(options: MessageBoxOptions) {
    options.title = 'OpenDesign TV';
    return mainWindow && !mainWindow.isDestroyed()
      ? dialog.showMessageBox(mainWindow, options)
      : dialog.showMessageBox(options);
  }

  return createDesktopUpdates({
    // A release update would replace a candidate with a production-only app.
    report: updateTracking?.report,
    packaged: app.isPackaged,
    candidate: Boolean(candidate),
    async notify(notice) {
      if (shutdown.active) return;
      const zh = usesChinese();
      const details = {
        current: zh ? `当前版本 ${app.getVersion()}` : `Current version: ${app.getVersion()}`,
        development: zh ? '开发版不支持检查更新。' : 'Development builds cannot check for updates.',
        unsupported: zh ? '此安装方式不支持检查更新。' : 'This installation does not support update checks.',
        failed: zh ? '无法获取版本信息。请检查网络连接后重试。' : 'Could not retrieve version information. Check your connection and try again.',
        download: zh ? '无法下载更新。请稍后重试。' : 'Could not download the update. Try again later.',
        open: zh ? '无法在浏览器中开始下载。请稍后重试。' : 'Could not start the download in your browser. Try again later.',
      };
      await show({
        type: 'info',
        message: notice === 'current'
          ? (zh ? 'OpenDesign TV 已是最新版本' : 'OpenDesign TV is up to date')
          : (zh ? 'OpenDesign TV 检查更新失败' : 'OpenDesign TV could not check for updates'),
        detail: details[notice],
        buttons: [zh ? '好' : 'OK'],
        defaultId: 0,
        cancelId: 0,
      });
    },
    userData: app.getPath('userData'),
    openExternal: url => shell.openExternal(url),
    async promptRelease(version, shown) {
      if (shutdown.active || (!updates.manual && (!mainWindow || mainWindow.isDestroyed()))) return;
      const zh = usesChinese();
      const dialog = show({
        type: 'info',
        message: zh ? `发现新版本 OpenDesign TV ${version}` : `OpenDesign TV ${version} is available`,
        detail: zh ? '可通过浏览器下载安装包，手动更新。' : 'Download the installer in your browser to update manually.',
        buttons: zh ? ['下载新版本', '稍后', '不再提示这个版本'] : ['Download update', 'Later', 'Skip this version'],
        defaultId: 1,
        cancelId: 1,
      });
      shown();
      const { response } = await dialog;
      if (response === 0) return 'open';
      return response === 2 ? 'skip' : 'later';
    },
    nativeMacUpdater: autoUpdater,
    showReady(version, restart, shown, failed) {
      if (shutdown.active) return;
      // On macOS isSupported() can be true even when the user hasn't granted
      // permission. Keep a passive command available even with no window open.
      if (platform === 'darwin') {
        menuUpdateVersion = version;
        installMenu();
      }
      if (!Notification.isSupported()) return;
      const zh = usesChinese();
      const notification = new Notification({
        title: zh ? `OpenDesign TV ${version} 已准备好` : `OpenDesign TV ${version} is ready`,
        body: zh ? '退出时将自动更新。点击此通知立即重启。' : 'Updates automatically when you quit. Click to restart now.',
        silent: true,
        ...(platform === 'darwin' ? { actions: [{ type: 'button' as const, text: zh ? '立即重启' : 'Restart now' }] } : {}),
      });
      if (platform === 'win32') {
        // Electron's default toast has no launch arguments. A click in
        // Action Center can arrive via COM after the live banner times out.
        const xml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
        notification.toastXml = `<toast launch="type=click&amp;tag=${notification.id}">` +
          `<visual><binding template="ToastGeneric"><text>${xml(notification.title)}</text>` +
          `<text>${xml(notification.body)}</text></binding></visual><audio silent="true"/></toast>`;
        // Keep this notification alive and ignore other or stale activations.
        // The live click and COM callback share the same one-shot restart.
        Notification.handleActivation(details => {
          if (details.type === 'click' && details.arguments === `type=click&tag=${notification.id}` &&
              !shutdown.active && updates.staged?.target === version) restart();
        });
      }
      notification.once('show', shown);
      notification.once('failed', failed);
      notification.once('click', restart);
      notification.once('action', restart);
      notification.show();
    },
    async confirmRestart(version, shown) {
      if (shutdown.active) return;
      const zh = usesChinese();
      const dialog = show({
        type: 'info',
        message: zh ? `OpenDesign TV ${version} 已下载，是否重启安装？` : `Restart to install OpenDesign TV ${version}?`,
        detail: zh ? '选择稍后，退出应用时将自动更新。' : 'Choose Later to update automatically when you quit.',
        buttons: zh ? ['立即重启', '稍后'] : ['Restart now', 'Later'],
        defaultId: 1,
        cancelId: 1,
      });
      shown();
      const result = await dialog;
      if (!shutdown.active) return result.response === 0;
    },
    restartAndInstall,
  });
}

void app.whenReady().then(async () => {
  app.setName('OpenDesign TV');
  updates = createUpdates();
  registerIpc();
  installMenu();
  await openMainWindow(startupPreferences);
  const stopUpdates = updates.start(powerMonitor);
  app.on('will-quit', stopUpdates);
}).catch(error => {
  dialog.showErrorBox('OpenDesign TV', usesChinese()
    ? `无法启动 OpenDesign TV：${String(error)}`
    : `Unable to start OpenDesign TV: ${String(error)}`);
  app.quit();
});
