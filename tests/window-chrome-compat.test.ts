import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Page } from 'puppeteer-core';
import { createServer } from '../server/index.ts';
import { launchBrowser } from './helpers/browser.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_DIST_DIR = path.join(REPO_ROOT, 'web', 'dist');

function resolveChromeBinary(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter((v): v is string => Boolean(v));
  return candidates.find((p) => existsSync(p)) ?? null;
}

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function injectDesktopPreload(
  page: Page,
  opts: {
    platform: 'darwin' | 'win32' | 'linux';
    insetLeft?: number;
    insetRight?: number;
    titleBarHeight?: number;
    initialFullScreen?: boolean;
  },
) {
  await page.evaluateOnNewDocument((cfg) => {
    const win = window as unknown as Record<string, unknown>;
    const listeners = new Set<(state: { isFullScreen: boolean }) => void>();
    let fullScreen = Boolean(cfg.initialFullScreen);
    win.__TEST_SET_FULLSCREEN__ = (next: boolean) => {
      fullScreen = next;
      for (const listener of listeners) listener({ isFullScreen: fullScreen });
    };
    win.__OPENTV_DESKTOP__ = {
      isDesktop: true,
      platform: cfg.platform,
      insetLeft: cfg.insetLeft ?? (cfg.platform === 'darwin' ? 76 : 0),
      insetRight: cfg.insetRight ?? (cfg.platform === 'win32' ? 138 : 0),
      titleBarHeight: cfg.titleBarHeight ?? (cfg.platform === 'linux' ? 0 : 40),
      selectFolder: async () => null,
      getAppInfo: async () => ({
        isDesktop: true,
        platform: cfg.platform,
        arch: 'arm64',
        appVersion: '0.1.0',
        electronVersion: '43.9.2',
        chromeVersion: '132.0.0',
        nodeVersion: '22.19.0',
        isPackaged: false,
        projectsDir: '/tmp',
      }),
      setTheme: async () => undefined,
      openExternal: async () => ({ ok: true }),
      openPath: async () => ({ ok: true }),
      windowMinimize: async () => undefined,
      windowToggleMaximize: async () => undefined,
      windowClose: async () => undefined,
      getWindowState: async () => ({ isFullScreen: fullScreen }),
      subscribeWindowState: (cb: (state: { isFullScreen: boolean }) => void) => {
        listeners.add(cb);
        return () => { listeners.delete(cb); };
      },
      subscribeMenuActions: () => () => undefined,
    };
  }, opts);
}

describe('Cross-platform Window Chrome & Workbench Safe-Area Compatibility', () => {
  it('avoids OS window control overlap on macOS (windowed & fullscreen), Windows, Linux, and Web', async (t) => {
    const executablePath = resolveChromeBinary();
    if (!executablePath || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
      return t.skip('Requires built web/dist and local Chrome binary');
    }

    const dir = await makeTempDir('opentv-window-chrome-');
    const handle = await createServer({
      projectsDir: path.join(dir, 'projects'),
      configPath: path.join(dir, 'config.json'),
      templatesPath: path.join(dir, 'templates.json'),
      prismCatalog: { env: 'off' },
      webDistDir: WEB_DIST_DIR,
      enableWatcher: false,
      writeRuntimeState: false,
    });
    t.after(() => handle.close());

    const { project, canvas } = await handle.store.createProject({ name: 'Chrome Test Project' });
    await handle.store.addNode(project.id, canvas.id, {
      type: 'editor',
      position: { x: 100, y: 100 },
      data: { label: 'Final Cut' },
    });
    await handle.store.addNode(project.id, canvas.id, {
      type: 'stage3d',
      position: { x: 640, y: 100 },
      data: { label: 'Stage 3D' },
    });

    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await launchBrowser(t, { executablePath, args: ['--no-sandbox', '--disable-gpu'] });
    t.after(() => browser.close());

    const openWorkbench = async (page: Page, testId: string, overlaySelector: string) => {
      await page.waitForSelector(`[data-testid="${testId}"]`, { visible: true });
      await page.$eval(`[data-testid="${testId}"]`, (el) => {
        (el as HTMLButtonElement).click();
      });
      await page.waitForSelector(overlaySelector, { visible: true });
    };

    const closeWorkbench = async (page: Page, selector: string) => {
      await page.click(selector);
      await page.waitForSelector(selector, { hidden: true });
    };

    // 1. macOS Electron: windowed -> fullscreen -> windowed
    {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      await page.setViewport({ width: 1280, height: 800 });
      await page.evaluateOnNewDocument(() => {
        localStorage.setItem('opentv.locale', 'zh-CN');
      });
      await injectDesktopPreload(page, { platform: 'darwin' });

      await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="dismiss-banner"]');
      await page.click('[data-testid="dismiss-banner"]');
      await page.waitForSelector('.otv-announcement', { hidden: true });
      await page.waitForSelector('[data-testid="tab-home-btn"]');

      const macWindowed = await page.evaluate(() => {
        const app = document.querySelector('.otv-app')!;
        const row1 = document.querySelector('.otv-row1')!;
        const homeBtn = document.querySelector('[data-testid="tab-home-btn"]')!;
        const rightGroup = document.querySelector('.otv-row1-right')!;
        return {
          chromeAttr: app.getAttribute('data-window-chrome'),
          platformAttr: app.getAttribute('data-platform'),
          insetLeftVar: getComputedStyle(app).getPropertyValue('--otv-win-inset-left').trim(),
          row1Height: row1.getBoundingClientRect().height,
          homeBtnLeft: homeBtn.getBoundingClientRect().left,
          rightGroupRight: rightGroup.getBoundingClientRect().right,
        };
      });
      assert.equal(macWindowed.chromeAttr, 'overlay');
      assert.equal(macWindowed.platformAttr, 'darwin');
      assert.equal(macWindowed.insetLeftVar, '76px');
      assert.equal(macWindowed.row1Height, 40);
      assert.ok(macWindowed.homeBtnLeft >= 76, `Expected macOS Home btn left >= 76, got ${macWindowed.homeBtnLeft}`);

      // Video Editor Workbench clears macOS traffic lights
      await openWorkbench(page, 'open-video-editor-btn', '[data-testid="video-editor-workbench"]');
      const veMac = await page.evaluate(() => {
        const header = document.querySelector('.otv-ve-header')!;
        const closeBtn = document.querySelector('[data-testid="close-video-editor-btn"]')!;
        return {
          headerHeight: header.getBoundingClientRect().height,
          closeLeft: closeBtn.getBoundingClientRect().left,
        };
      });
      assert.equal(veMac.headerHeight, 46);
      assert.ok(veMac.closeLeft >= 76, `Expected macOS Video Editor close btn left >= 76, got ${veMac.closeLeft}`);
      await closeWorkbench(page, '[data-testid="close-video-editor-btn"]');

      // 3D Director Workbench clears macOS traffic lights
      await openWorkbench(page, 'open-director-3d-btn', '[data-testid="director-3d-workbench"]');
      const d3dMac = await page.evaluate(() => {
        const header = document.querySelector('.otv-d3d-header')!;
        const closeBtn = header.querySelector('button')!;
        return {
          headerHeight: header.getBoundingClientRect().height,
          closeLeft: closeBtn.getBoundingClientRect().left,
        };
      });
      assert.equal(d3dMac.headerHeight, 46);
      assert.ok(d3dMac.closeLeft >= 76, `Expected macOS 3D Director close btn left >= 76, got ${d3dMac.closeLeft}`);
      await closeWorkbench(page, '.otv-d3d-header button');

      // Toggle native macOS fullscreen -> insets collapse to 0px and row1 restores 36px
      await page.evaluate(() => {
        (window as unknown as { __TEST_SET_FULLSCREEN__: (v: boolean) => void }).__TEST_SET_FULLSCREEN__(true);
      });
      await page.waitForFunction(() => !document.querySelector('.otv-app')?.getAttribute('data-window-chrome'));
      const macFullscreen = await page.evaluate(() => {
        const app = document.querySelector('.otv-app')!;
        const row1 = document.querySelector('.otv-row1')!;
        const homeBtn = document.querySelector('[data-testid="tab-home-btn"]')!;
        return {
          insetLeftVar: getComputedStyle(app).getPropertyValue('--otv-win-inset-left').trim(),
          row1Height: row1.getBoundingClientRect().height,
          homeBtnLeft: homeBtn.getBoundingClientRect().left,
        };
      });
      assert.equal(macFullscreen.insetLeftVar, '0px');
      assert.equal(macFullscreen.row1Height, 36);
      assert.ok(macFullscreen.homeBtnLeft < 32, `Expected fullscreen Home btn left < 32, got ${macFullscreen.homeBtnLeft}`);

      await context.close();
    }

    // 1b. macOS & Windows with announcement banner visible (not dismissed)
    for (const platform of ['darwin', 'win32'] as const) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      await page.setViewport({ width: 1280, height: 800 });
      await page.evaluateOnNewDocument(() => {
        localStorage.setItem('opentv.locale', 'zh-CN');
        localStorage.removeItem('opentv.announcementDismissed');
      });
      await injectDesktopPreload(page, { platform });

      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.otv-announcement');

      const bannerState = await page.evaluate(() => {
        const banner = document.querySelector('.otv-announcement')!;
        const dismiss = document.querySelector('[data-testid="dismiss-banner"]')!;
        const row1 = document.querySelector('.otv-row1')!;
        const start = document.querySelector('.otv-row1-start')!;
        const csBanner = getComputedStyle(banner);
        return {
          bannerHeight: banner.getBoundingClientRect().height,
          bannerPaddingLeft: parseFloat(csBanner.paddingLeft),
          bannerPaddingRight: parseFloat(csBanner.paddingRight),
          dismissRight: dismiss.getBoundingClientRect().right,
          row1TopChrome: row1.getAttribute('data-top-chrome'),
          startWindowInset: start.getAttribute('data-window-inset'),
        };
      });
      assert.ok(bannerState.bannerHeight >= 40, `Expected ${platform} banner height >= 40, got ${bannerState.bannerHeight}`);
      assert.equal(bannerState.row1TopChrome, null);
      assert.equal(bannerState.startWindowInset, null);
      if (platform === 'darwin') {
        assert.ok(bannerState.bannerPaddingLeft >= 76);
      } else {
        assert.ok(bannerState.bannerPaddingRight >= 138);
        assert.ok(bannerState.dismissRight <= 1280 - 138);
      }

      await context.close();
    }

    // 2. Windows Electron (also tested at minWidth 960px to verify zero header overflow)
    {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      await page.setViewport({ width: 960, height: 700 });
      await page.evaluateOnNewDocument(() => {
        localStorage.setItem('opentv.locale', 'zh-CN');
      });
      await injectDesktopPreload(page, { platform: 'win32' });

      await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="dismiss-banner"]');
      await page.click('[data-testid="dismiss-banner"]');
      await page.waitForSelector('.otv-announcement', { hidden: true });
      await page.waitForSelector('[data-testid="tab-home-btn"]');

      const winWindowed = await page.evaluate(() => {
        const app = document.querySelector('.otv-app')!;
        const row1 = document.querySelector('.otv-row1')!;
        const homeBtn = document.querySelector('[data-testid="tab-home-btn"]')!;
        const rightGroup = document.querySelector('.otv-row1-right')!;
        return {
          chromeAttr: app.getAttribute('data-window-chrome'),
          platformAttr: app.getAttribute('data-platform'),
          insetRightVar: getComputedStyle(app).getPropertyValue('--otv-win-inset-right').trim(),
          row1Height: row1.getBoundingClientRect().height,
          homeBtnLeft: homeBtn.getBoundingClientRect().left,
          rightGroupRight: rightGroup.getBoundingClientRect().right,
        };
      });
      assert.equal(winWindowed.chromeAttr, 'overlay');
      assert.equal(winWindowed.platformAttr, 'win32');
      assert.equal(winWindowed.insetRightVar, '138px');
      assert.equal(winWindowed.row1Height, 40);
      assert.ok(winWindowed.homeBtnLeft < 32, `Expected Windows Home btn left < 32, got ${winWindowed.homeBtnLeft}`);
      assert.ok(
        winWindowed.rightGroupRight <= 960 - 138,
        `Expected Windows row1 right <= 822, got ${winWindowed.rightGroupRight}`,
      );

      // Video Editor Workbench clears Windows caption overlay on the right
      await openWorkbench(page, 'open-video-editor-btn', '[data-testid="video-editor-workbench"]');
      const veWin = await page.evaluate(() => {
        const header = document.querySelector('.otv-ve-header')!;
        const rightGroup = document.querySelector('.otv-ve-header-right')!;
        const closeBtn = document.querySelector('[data-testid="close-video-editor-btn"]')!;
        return {
          scrollWidth: header.scrollWidth,
          clientWidth: header.clientWidth,
          closeLeft: closeBtn.getBoundingClientRect().left,
          rightGroupRight: rightGroup.getBoundingClientRect().right,
        };
      });
      assert.ok(veWin.closeLeft < 32);
      assert.ok(veWin.rightGroupRight <= 960 - 138, `Expected Windows VE right <= 822, got ${veWin.rightGroupRight}`);
      assert.ok(veWin.scrollWidth <= veWin.clientWidth + 1, `Expected VE header not to overflow: ${veWin.scrollWidth} > ${veWin.clientWidth}`);
      await closeWorkbench(page, '[data-testid="close-video-editor-btn"]');

      // 3D Director Workbench clears Windows caption overlay on the right
      await openWorkbench(page, 'open-director-3d-btn', '[data-testid="director-3d-workbench"]');
      const d3dWin = await page.evaluate(() => {
        const header = document.querySelector('.otv-d3d-header')!;
        const rightGroup = document.querySelector('.otv-d3d-header-right')!;
        return {
          scrollWidth: header.scrollWidth,
          clientWidth: header.clientWidth,
          rightGroupRight: rightGroup.getBoundingClientRect().right,
        };
      });
      assert.ok(d3dWin.rightGroupRight <= 960 - 138, `Expected Windows 3D Director right <= 822, got ${d3dWin.rightGroupRight}`);
      assert.ok(d3dWin.scrollWidth <= d3dWin.clientWidth + 1, `Expected 3D header not to overflow: ${d3dWin.scrollWidth} > ${d3dWin.clientWidth}`);
      await closeWorkbench(page, '.otv-d3d-header button');

      await context.close();
    }

    // 3. Linux Desktop & Web Browser (native / no overlay insets)
    for (const mode of ['linux', 'web'] as const) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      await page.setViewport({ width: 1280, height: 800 });
      await page.evaluateOnNewDocument(() => {
        localStorage.setItem('opentv.locale', 'zh-CN');
      });
      if (mode === 'linux') {
        await injectDesktopPreload(page, { platform: 'linux', insetLeft: 0, insetRight: 0, titleBarHeight: 0 });
      }

      await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="dismiss-banner"]');
      await page.click('[data-testid="dismiss-banner"]');
      await page.waitForSelector('.otv-announcement', { hidden: true });
      await page.waitForSelector('[data-testid="tab-home-btn"]');

      const state = await page.evaluate(() => {
        const app = document.querySelector('.otv-app')!;
        const row1 = document.querySelector('.otv-row1')!;
        const start = document.querySelector('.otv-row1-start')!;
        return {
          chromeAttr: app.getAttribute('data-window-chrome'),
          topChromeAttr: row1.getAttribute('data-top-chrome'),
          row1Height: row1.getBoundingClientRect().height,
          startPaddingLeft: parseFloat(getComputedStyle(start).paddingLeft),
          row1PaddingRight: parseFloat(getComputedStyle(row1).paddingRight),
        };
      });
      assert.equal(state.chromeAttr, null);
      assert.equal(state.topChromeAttr, null);
      assert.equal(state.row1Height, 36);
      assert.equal(state.startPaddingLeft, 12);
      assert.equal(state.row1PaddingRight, 12);

      await openWorkbench(page, 'open-video-editor-btn', '[data-testid="video-editor-workbench"]');
      const veCloseLeft = await page.$eval(
        '[data-testid="close-video-editor-btn"]',
        (el) => el.getBoundingClientRect().left,
      );
      assert.ok(veCloseLeft >= 16 && veCloseLeft < 32, `Expected ${mode} VE close btn left near 16, got ${veCloseLeft}`);
      await closeWorkbench(page, '[data-testid="close-video-editor-btn"]');

      await context.close();
    }
  });
});
