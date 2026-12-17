import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { createCanvasSaves } from '../web/src/store/canvasSaves.ts';
import { desktopAppVersion } from '../web/src/components/settings/desktopVersion.ts';
import { settingsNavFor } from '../web/src/i18n/settings-nav.ts';
import { connectShell } from '@opendesignai/shell-sdk';
import {
  appInfo, appUpdates, bindHost, createStandaloneHost, diagnostics, EMPTY_WINDOW_CHROME, external, folder,
  getHost, menu, nativeCanvasFlush, nativeLocale, nativeTheme, projectShortcuts, readWindowChrome,
  titleBar, windowControls, type WindowChromeState,
} from '../web/src/host.ts';

test('web exposes no desktop capabilities, even with a misleading UA', async () => {
  const web = createStandaloneHost({ navigator: { platform: 'MacIntel', userAgent: 'Electron' } });
  assert.equal(web.platform, 'darwin');
  assert.equal(web.surface, 'web');
  assert.equal((await web.info()).hostKind, 'web');
  assert.deepEqual(await web.capabilities(), []);
  assert.equal(web.insets, undefined);
  assert.equal(web.available(folder), false);
  const result = await web.invoke(folder, 'selectFolder');
  assert.ok(!result.ok && result.error.code === 'UNSUPPORTED');
  web.subscribe(menu, 'action', () => assert.fail())();
});

test('standalone capabilities negotiate with shell-sdk and delegate to Electron', async () => {
  const calls: string[] = [];
  const host = createStandaloneHost({
    __OPENTV_DESKTOP__: {
      platform: 'darwin', insetLeft: 76,
      selectFolder: async () => '/chosen',
      setLocale: async locale => { calls.push(locale); },
      setTheme: async theme => { calls.push(theme); },
      openExternal: async url => { calls.push(url); return { ok: false, error: 'denied' }; },
      getAppInfo: async () => ({ isPackaged: true }),
      windowClose: async () => { calls.push('close'); },
    },
    opentvDesktop: { selectFolder: async () => assert.fail('prefer primary bridge') },
  });
  assert.equal(host.surface, 'desktop');
  const sdk = await connectShell(host);
  for (const id of [folder, nativeCanvasFlush, nativeLocale, nativeTheme, external, titleBar, appInfo, windowControls] as const) {
    assert.ok(host.available(id) && sdk.available(id));
  }
  assert.equal(sdk.available('opentv.folder@2'), false);
  assert.deepEqual(await host.invoke(folder, 'selectFolder'), { ok: true, data: '/chosen' });
  assert.deepEqual(await host.invoke(titleBar, 'getInsets'), { ok: true, data: { paddingLeft: 76 } });
  assert.deepEqual(await host.invoke(appInfo, 'getAppInfo'), { ok: true, data: { isPackaged: true } });
  const invalid = await host.invoke(nativeTheme, 'setTheme', { theme: 'system' });
  assert.ok(!invalid.ok && invalid.error.code === 'INVALID_PARAMS');
  await host.invoke(nativeTheme, 'setTheme', { theme: 'dark' });
  const badLanguage = await host.invoke(nativeLocale, 'setLocale', { locale: 'invalid' });
  assert.ok(!badLanguage.ok && badLanguage.error.code === 'INVALID_PARAMS');
  await host.invoke(nativeLocale, 'setLocale', { locale: 'zh-CN' });
  await host.invoke(nativeLocale, 'setLocale', { locale: 'system' });
  assert.deepEqual(await host.invoke(external, 'openExternal', { url: 'example:open' }),
    { ok: true, data: { ok: false, error: 'denied' } });
  const removed = await host.invoke('opentv.path@1', 'openPath', { path: '/outside' });
  assert.ok(!removed.ok && removed.error.code === 'UNSUPPORTED');
  await host.invoke(windowControls, 'windowClose');
  const missing = await host.invoke(windowControls, 'windowMinimize');
  assert.ok(!missing.ok && missing.error.code === 'UNSUPPORTED');
  assert.deepEqual(calls, ['dark', 'zh-CN', 'system', 'example:open', 'close']);
});

test('About reads the running Electron version and falls back when app info is unavailable', async () => {
  const desktop = (getAppInfo: () => Promise<unknown>) => createStandaloneHost({
    __OPENTV_DESKTOP__: { platform: 'win32', getAppInfo },
  });
  assert.equal(await desktopAppVersion(desktop(async () => ({ appVersion: '0.0.9' }))), '0.0.9');
  assert.equal(await desktopAppVersion(desktop(async () => ({ appVersion: ' ' }))), undefined);
  assert.equal(await desktopAppVersion(desktop(async () => { throw new Error(); })), undefined);
  assert.equal(await desktopAppVersion(createStandaloneHost()), undefined);
});

test('Windows exposes updates in the About label and settings search in both languages', () => {
  for (const locale of ['en-US', 'zh-CN'] as const) {
    const { nav } = settingsNavFor(locale, true);
    assert.equal(nav.items.about, locale === 'zh-CN' ? '关于与更新' : 'About & Updates');
    assert.ok(nav.keywords.about.includes('check for updates') && nav.keywords.about.includes('检查更新'));
    assert.doesNotMatch(settingsNavFor(locale, false).nav.items.about, /Updates|更新/);
  }
});

test('update checks require a desktop preload and forward only checking state', async () => {
  assert.equal(createStandaloneHost().available(appUpdates), false);
  assert.equal(createStandaloneHost({ __OPENTV_DESKTOP__: {} }).available(appUpdates), false);
  const states: unknown[] = [];
  const host = createStandaloneHost({ __OPENTV_DESKTOP__: {
    checkForUpdates: async () => { throw new Error('private IPC details'); },
    subscribeUpdateChecking(callback) {
      callback(true);
      return () => states.push('unsubscribed');
    },
  } });
  assert.ok(host.available(appUpdates));
  host.subscribe(appUpdates, 'unknown', () => assert.fail())();
  host.subscribe(appUpdates, 'checking', value => states.push(value))();
  assert.deepEqual(states, [true, 'unsubscribed']);
  assert.deepEqual(await host.invoke(appUpdates, 'checkForUpdates'), {
    ok: false, error: { code: 'EXEC_FAILED', message: 'Native call failed' },
  });
});

test('ready updates forward only a valid version and bounded actions', async () => {
  const calls: unknown[][] = [];
  const states: unknown[] = [];
  const host = createStandaloneHost({ __OPENTV_DESKTOP__: {
    checkForUpdates: async () => {},
    subscribeUpdateReady(callback) {
      for (const value of [
        { version: '0.1.3', dismissed: false }, { version: '0.1.3' }, { version: '/Users/alice', dismissed: true },
        { version: '0.1.4-test.3', dismissed: true }, null,
      ]) callback(value);
      return () => states.push('unsubscribed');
    },
    updateReadyAction: async (...args) => { calls.push(args); },
  } });
  const caps = await host.capabilities();
  assert.deepEqual(caps.find(cap => cap.name === 'opentv.updates')?.events, ['ready']);
  host.subscribe(appUpdates, 'ready', value => states.push(value))();
  assert.deepEqual(states, [
    { version: '0.1.3', dismissed: false }, null, null, { version: '0.1.4-test.3', dismissed: true }, null, 'unsubscribed',
  ]);
  assert.deepEqual(await host.invoke(appUpdates, 'readyAction', { action: 'restart', version: '0.1.3', source: 'settings' }), { ok: true, data: null });
  for (const params of [{ action: 'install', version: '0.1.3' }, { action: 'later' }, { action: 'later', version: '0.1.3', source: 'menu' }]) {
    assert.equal((await host.invoke(appUpdates, 'readyAction', params)).ok, false);
  }
  assert.deepEqual(calls, [['restart', '0.1.3', 'settings']]);
  // Older preloads without the ready bridge keep the check-only capability.
  const legacy = createStandaloneHost({ __OPENTV_DESKTOP__: { checkForUpdates: async () => {} } });
  assert.equal((await legacy.invoke(appUpdates, 'readyAction', { action: 'later', version: '0.1.3' })).ok, false);
  legacy.subscribe(appUpdates, 'ready', () => assert.fail())();
});

test('legacy picker, cancellation, partial preloads and IPC failures degrade independently', async () => {
  const legacy = createStandaloneHost({ opentvDesktop: { selectFolder: async () => null } });
  assert.ok(legacy.available(folder));
  assert.equal(legacy.surface, 'web');
  assert.equal((await legacy.info()).hostKind, 'web');
  assert.equal(legacy.available(projectShortcuts), false);
  assert.equal(legacy.available(titleBar), false);
  assert.deepEqual(await legacy.invoke(folder, 'selectFolder'), { ok: true, data: null });
  const partial = createStandaloneHost({ __OPENTV_DESKTOP__: {
    platform: 'win32', selectFolder: async () => { throw new Error('IPC failed'); },
  } });
  assert.equal(partial.available(nativeTheme), false);
  assert.equal(partial.available(external), false);
  assert.deepEqual(partial.insets, { paddingRight: 138 });
  assert.equal((await partial.invoke(folder, 'selectFolder')).ok, false);
  const linux = createStandaloneHost({ __OPENTV_DESKTOP__: { platform: 'linux', insetLeft: 0 } });
  assert.deepEqual(linux.insets, { paddingLeft: 0 });
  assert.deepEqual(readWindowChrome(linux), EMPTY_WINDOW_CHROME);
});

test('window chrome state adapts across Web, macOS, Windows WCO, Linux, and fullscreen', async () => {
  const web = createStandaloneHost({ navigator: { platform: 'MacIntel', userAgent: 'Chrome' } });
  assert.deepEqual(readWindowChrome(web), EMPTY_WINDOW_CHROME);
  const webEvents: unknown[] = [];
  web.subscribe(titleBar, 'change', payload => webEvents.push(payload))();
  assert.deepEqual(webEvents, []);

  // macOS windowed -> fullscreen -> windowed
  const macListeners = new Set<(state: { isFullScreen?: boolean }) => void>();
  const mac = createStandaloneHost({
    __OPENTV_DESKTOP__: {
      platform: 'darwin',
      insetLeft: 76,
      titleBarHeight: 40,
      getWindowState: async () => ({ isFullScreen: false }),
      subscribeWindowState(cb) {
        macListeners.add(cb);
        return () => { macListeners.delete(cb); };
      },
    },
  });
  assert.deepEqual(readWindowChrome(mac), {
    overlay: true, insetLeft: 76, insetRight: 0, titleBarHeight: 40, isFullScreen: false,
  });
  assert.deepEqual(await mac.invoke(titleBar, 'getChromeState'), {
    ok: true,
    data: { overlay: true, insetLeft: 76, insetRight: 0, titleBarHeight: 40, isFullScreen: false },
  });
  const macStates: WindowChromeState[] = [];
  const unsubMac = mac.subscribe(titleBar, 'change', payload => {
    macStates.push(payload as WindowChromeState);
  });
  for (const listener of macListeners) listener({ isFullScreen: true });
  assert.deepEqual(macStates.at(-1), {
    overlay: false, insetLeft: 0, insetRight: 0, titleBarHeight: 0, isFullScreen: true,
  });
  assert.deepEqual(readWindowChrome(mac), {
    overlay: false, insetLeft: 0, insetRight: 0, titleBarHeight: 0, isFullScreen: true,
  });
  for (const listener of macListeners) listener({ isFullScreen: false });
  assert.deepEqual(macStates.at(-1), {
    overlay: true, insetLeft: 76, insetRight: 0, titleBarHeight: 40, isFullScreen: false,
  });
  unsubMac();
  assert.equal(macListeners.size, 0);

  // Windows fallback -> live WCO -> geometrychange -> fullscreen
  const wcoListeners = new Set<() => void>();
  const winFsListeners = new Set<(state: { isFullScreen?: boolean }) => void>();
  let wcoVisible = false;
  let wcoRect = { x: 0, y: 0, width: 1040, height: 40 };
  const winHostWindow = {
    innerWidth: 1200,
    __OPENTV_DESKTOP__: {
      platform: 'win32' as const,
      insetRight: 138,
      titleBarHeight: 40,
      subscribeWindowState(cb: (state: { isFullScreen?: boolean }) => void) {
        winFsListeners.add(cb);
        return () => { winFsListeners.delete(cb); };
      },
    },
    navigator: {
      platform: 'Win32',
      userAgent: 'Electron',
      windowControlsOverlay: {
        get visible() { return wcoVisible; },
        getTitlebarAreaRect: () => wcoRect,
        addEventListener(_type: 'geometrychange', cb: () => void) { wcoListeners.add(cb); },
        removeEventListener(_type: 'geometrychange', cb: () => void) { wcoListeners.delete(cb); },
      },
    },
  };
  const winHost = createStandaloneHost(winHostWindow);
  assert.deepEqual(readWindowChrome(winHost), {
    overlay: true, insetLeft: 0, insetRight: 138, titleBarHeight: 40, isFullScreen: false,
  });

  const winStates: WindowChromeState[] = [];
  const unsubWin = winHost.subscribe(titleBar, 'change', payload => {
    winStates.push(payload as WindowChromeState);
  });
  wcoVisible = true;
  wcoRect = { x: 140, y: 0, width: 998, height: 38 };
  for (const cb of wcoListeners) cb();
  assert.deepEqual(winStates.at(-1), {
    overlay: true, insetLeft: 140, insetRight: 62, titleBarHeight: 38, isFullScreen: false,
  });

  for (const cb of winFsListeners) cb({ isFullScreen: true });
  assert.deepEqual(winStates.at(-1), {
    overlay: false, insetLeft: 0, insetRight: 0, titleBarHeight: 0, isFullScreen: true,
  });
  unsubWin();
  assert.equal(wcoListeners.size, 0);
  assert.equal(winFsListeners.size, 0);
});

test('beforeunload skips a second canvas write only when the host flushes before discard', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const host of [
    createStandaloneHost({ __OPENTV_DESKTOP__: { platform: 'darwin' } }),
    createStandaloneHost({ opentvDesktop: { selectFolder: async () => null } }),
  ]) {
    const release = bindHost(host);
    try {
      const saves = createCanvasSaves();
      let writes = 0;
      saves.enqueue('p:a', async () => { writes++; });
      const event = new Event('beforeunload', { cancelable: true });
      saves.beforeUnload(event as BeforeUnloadEvent);
      assert.ok(event.defaultPrevented);
      assert.equal(writes, host.surface === 'desktop' ? 0 : 1);
      await saves.flushAll();
      assert.equal(writes, 1);
    } finally {
      release();
    }
  }
});

test('only Windows and Linux preloads delegate project shortcuts, independently of menu IPC', async () => {
  for (const platform of ['win32', 'linux', 'darwin'] as const) {
    const host = createStandaloneHost({ __OPENTV_DESKTOP__: { platform } });
    assert.equal(host.available(menu), false);
    assert.equal(host.available(projectShortcuts), platform !== 'darwin');
    assert.equal((await connectShell(host)).available(projectShortcuts), platform !== 'darwin');
  }
  const web = createStandaloneHost({ navigator: { platform: 'Win32', userAgent: 'Electron' } });
  assert.equal(web.available(projectShortcuts), false);
});

test('menu subscriptions filter by capability and event and release the preload listener', () => {
  const listeners = new Set<(action: string) => void>();
  const host = createStandaloneHost({ __OPENTV_DESKTOP__: {
    subscribeMenuActions(callback) {
      listeners.add(callback);
      return () => { listeners.delete(callback); };
    },
  } });
  assert.ok(host.available(menu));
  host.subscribe('opentv.menu@2', 'action', () => assert.fail())();
  host.subscribe(menu, 'unknown', () => assert.fail())();
  const actions: unknown[] = [];
  const unsubscribe = host.subscribe(menu, 'action', action => actions.push(action));
  for (const listener of listeners) listener('new-project');
  unsubscribe();
  assert.deepEqual(actions, ['new-project']);
  assert.equal(listeners.size, 0);
});

test('an explicitly bound host takes precedence until released', () => {
  const injected = createStandaloneHost({ opentvDesktop: { selectFolder: async () => null } });
  const release = bindHost(injected);
  assert.equal(getHost(), injected);
  assert.ok(getHost().available(folder));
  release();
  assert.notEqual(getHost(), injected);
  assert.equal(getHost().available(folder), false);
});

test('only the host adapter can inspect preload globals or browser platform hints', async () => {
  const root = path.resolve('web/src');
  for (const file of await readdir(root, { recursive: true })) {
    if (file === 'host.ts' || !/\.[cm]?[jt]sx?$/.test(file)) continue;
    const source = await readFile(path.join(root, file), 'utf8');
    assert.doesNotMatch(source,
      /__OPENTV_DESKTOP__|opentvDesktop|userAgent|navigator\s*(?:\??\.|(?:\?\.)?\[)\s*['"]?platform/i, file);
  }
});

test('Windows Settings can open only the native logs directory through the diagnostics bridge', async () => {
  assert.equal(createStandaloneHost().available(diagnostics), false);
  const opened: unknown[][] = [];
  const host = createStandaloneHost({ __OPENTV_DESKTOP__: {
    platform: 'win32', exportDiagnostics: async () => {}, rendererError: async () => {},
    openLogsDir: async (...args) => { opened.push(args); },
  } });
  assert.ok((await host.invoke(diagnostics, 'openLogs', { path: 'ignored' })).ok);
  assert.deepEqual(opened, [[]]);
  const settings = await readFile(new URL('../web/src/components/settings/SettingsCenter.tsx', import.meta.url), 'utf8');
  assert.match(settings, /host\.invoke\(diagnostics, 'openLogs'\)/);
});
