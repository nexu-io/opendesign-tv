import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { projectShortcut } from '../web/src/utils/projectShortcuts.ts';
import { createServer } from '../server/index.ts';
import { eventBus } from '../server/events.ts';
import { hostedApiPrefix, standaloneApiPrefix } from '../shared/api-prefix.ts';
import {
  buildProjectPath,
  buildWorkspacePath,
  HOME_TAB_PATHS,
  homeTabToPath,
  normalizePathname,
  parseWorkspacePath,
  pathToHomeTab,
  type HomeTab,
} from '../web/src/router/paths.ts';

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

const CHROME_PATH =
  process.env.CHROME_PATH ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

describe('Desktop project shortcuts', () => {
  const ctrl = {
    ctrlKey: true, altKey: false, metaKey: false, shiftKey: false,
    repeat: false, isComposing: false, defaultPrevented: false,
  };
  const body = { tagName: 'BODY', isContentEditable: false };

  const idle = { modal: null, filePreview: null };
  const empty = { querySelectorAll: () => [] };

  it('maps Ctrl+N and Ctrl+O to the existing project menu actions', () => {
    assert.equal(projectShortcut({ ...ctrl, key: 'n' }, body, idle, empty), 'new-project');
    assert.equal(projectShortcut({ ...ctrl, key: 'O' }, body, idle, empty), 'link-folder');
    assert.equal(projectShortcut({ ...ctrl, key: 's' }, body, idle, empty), null);
  });

  it('ignores both shortcuts during file preview or while a menu or popover is visible', () => {
    const preview = { ...idle, filePreview: { projectId: 'p', path: 'notes.txt' } };
    for (const key of ['n', 'o']) {
      const event = { ...ctrl, key };
      assert.equal(projectShortcut(event, body, preview, empty), null);
      for (const selector of [
        '[role="menu"]', '[role="listbox"]', '.otv-od-positioner', '.otv-picker-popover', '.otv-dock-popover',
      ]) {
        let visible = true;
        const root = {
          querySelectorAll: (query: string) =>
            query.split(', ').includes(selector) ? [{ checkVisibility: () => visible }] : [],
        };
        assert.equal(projectShortcut(event, body, idle, root), null, selector);
        visible = false;
        assert.equal(projectShortcut(event, body, idle, root), key === 'n' ? 'new-project' : 'link-folder');
      }
    }
  });

  it('leaves editing, dialogs, repeated keys and other shortcuts alone', () => {
    for (const key of ['n', 'o']) {
      const event = { ...ctrl, key };
      for (const tagName of ['INPUT', 'SELECT', 'TEXTAREA']) {
        assert.equal(projectShortcut(event, { ...body, tagName }, idle, empty), null);
      }
      assert.equal(projectShortcut(event, { ...body, isContentEditable: true }, idle, empty), null);
      assert.equal(projectShortcut(event, body, { ...idle, modal: { kind: 'help' } }, empty), null);
      for (const change of [
        { ctrlKey: false }, { altKey: true }, { metaKey: true }, { shiftKey: true },
        { repeat: true }, { isComposing: true }, { defaultPrevented: true },
      ]) {
        assert.equal(projectShortcut({ ...event, ...change }, body, idle, empty), null);
      }
    }
  });
});

describe('OpenTV History Router & SPA Fallback Tests', () => {
  const tempDirs: string[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  after(async () => {
    for (const dir of tempDirs) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('maps home tabs and workspace paths cleanly using History API paths without hash', () => {
    const tabs = Object.keys(HOME_TAB_PATHS) as HomeTab[];
    for (const tab of tabs) {
      const p = homeTabToPath(tab);
      assert.ok(p.startsWith('/'), `Expected leading slash for ${tab}`);
      assert.ok(!p.includes('#'), `Hash routing is forbidden: ${p}`);
      assert.equal(pathToHomeTab(p), tab);
      if (p !== '/') {
        assert.equal(pathToHomeTab(`${p}/`), tab);
      }
    }

    assert.equal(normalizePathname(''), '/');
    assert.equal(normalizePathname('/plugins///'), '/plugins');
    assert.equal(pathToHomeTab('/projects/demo-1/canvas/c1'), null);
    assert.equal(pathToHomeTab('/unknown-page'), null);

    assert.equal(buildProjectPath('my project'), '/projects/my%20project');
    assert.equal(buildWorkspacePath('proj-1', 'canvas'), '/projects/proj-1/canvas');
    assert.equal(
      buildWorkspacePath('proj-1', 'canvas', 'canvas-2'),
      '/projects/proj-1/canvas/canvas-2',
    );
    assert.equal(
      buildWorkspacePath('proj-1', 'storyboard', 'canvas-2'),
      '/projects/proj-1/storyboard/canvas-2',
    );

    assert.deepEqual(parseWorkspacePath('/projects/proj-1'), {
      projectId: 'proj-1',
      viewMode: null,
    });
    assert.deepEqual(parseWorkspacePath('/projects/proj-1/canvas'), {
      projectId: 'proj-1',
      viewMode: 'canvas',
    });
    assert.deepEqual(parseWorkspacePath('/projects/proj-1/canvas/canvas-1/'), {
      projectId: 'proj-1',
      viewMode: 'canvas',
      canvasId: 'canvas-1',
    });
    assert.deepEqual(parseWorkspacePath('/projects/my%20proj/storyboard/ep%202'), {
      projectId: 'my proj',
      viewMode: 'storyboard',
      canvasId: 'ep 2',
    });
    assert.equal(parseWorkspacePath('/projects'), null);
    assert.equal(parseWorkspacePath('/projects/proj-1/invalid'), null);
    assert.equal(parseWorkspacePath('/projects/%E0%A4%A/canvas'), null);
  });

  it('serves index.html for SPA routes and returns 404 for missing /assets/* files', async () => {
    const projectsRoot = await makeTempDir('opentv-spa-proj-');
    const cfgDir = await makeTempDir('opentv-spa-cfg-');
    const fakeDist = await makeTempDir('opentv-spa-dist-');
    await mkdir(path.join(fakeDist, 'assets'), { recursive: true });
    await writeFile(
      path.join(fakeDist, 'index.html'),
      '<!doctype html><html><body><div id="root">SPA</div></body></html>',
      'utf8',
    );
    await writeFile(
      path.join(fakeDist, 'assets', 'index-abc123.js'),
      'console.log("ok");',
      'utf8',
    );
    await writeFile(
      path.join(fakeDist, 'assets', 'style-abc123.css'),
      'body{color:#fff}',
      'utf8',
    );

    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: projectsRoot,
      configPath: path.join(cfgDir, 'config.json'),
      templatesPath: path.join(cfgDir, 'templates.json'),
      webDistDir: `${fakeDist}${path.sep}`,
      enableWatcher: false,
    });

    try {
      const { url } = await handle.listen(0, '127.0.0.1');

      // All valid frontend routes (including /assets and deep workspace routes) must serve index.html
      const spaRoutes = [
        '/',
        '/index.html',
        '/projects',
        '/assets',
        '/assets/',
        '/mcp-hub',
        '/plugins',
        '/usage',
        '/academy',
        '/featured',
        '/challenge',
        '/projects/demo-proj',
        '/projects/demo-proj/canvas',
        '/projects/demo-proj/canvas/canvas-1',
        '/projects/demo-proj/storyboard/canvas-2',
        '/some/unknown/route',
      ];

      for (const route of spaRoutes) {
        const res = await fetch(`${url}${route}`);
        const body = await res.text();
        assert.equal(res.status, 200, `Expected 200 for SPA route ${route}`);
        assert.match(
          res.headers.get('content-type') || '',
          /text\/html/,
          `Expected text/html for SPA route ${route}`,
        );
        assert.equal(
          res.headers.get('cache-control'),
          'no-store, no-cache, must-revalidate',
          `Expected no-store Cache-Control for SPA route ${route}`,
        );
        assert.ok(body.includes('<div id="root">SPA</div>'), `Expected index.html for ${route}`);
      }

      // Existing hashed static assets under /assets/* return 200 with immutable cache
      const jsRes = await fetch(`${url}/assets/index-abc123.js`);
      assert.equal(jsRes.status, 200);
      assert.match(jsRes.headers.get('content-type') || '', /javascript/);
      assert.match(jsRes.headers.get('cache-control') || '', /immutable/);
      assert.equal(await jsRes.text(), 'console.log("ok");');

      const cssRes = await fetch(`${url}/assets/style-abc123.css`);
      assert.equal(cssRes.status, 200);
      assert.match(cssRes.headers.get('content-type') || '', /text\/css/);

      // Missing /assets/* static files MUST return 404 (not index.html)
      for (const missingAsset of [
        '/assets/missing-chunk-xyz.js',
        '//assets/missing-chunk-xyz.js',
        '/assets/missing-style.css',
        '/assets/nested/missing.js',
        '/assets/..%5cindex.html',
      ]) {
        const res = await fetch(`${url}${missingAsset}`);
        const body = await res.text();
        assert.equal(res.status, 404, `Expected 404 for missing static asset ${missingAsset}`);
        assert.ok(
          !(res.headers.get('content-type') || '').includes('text/html'),
          `Missing asset ${missingAsset} must not return text/html`,
        );
        assert.ok(
          !body.includes('<!doctype html>'),
          `Missing asset ${missingAsset} must not return index.html`,
        );
      }

      // Encoded path traversal under /assets/* returns 404 without serving HTML or escaping webDistDir
      const traversalRes = await fetch(`${url}/assets/..%2fpackage.json`);
      assert.equal(traversalRes.status, 404);
      assert.ok(!(await traversalRes.text()).includes('"name"'));

      // Missing API / MCP routes return JSON 404
      for (const apiPath of ['/api', '/api/does-not-exist', '/mcp/unknown']) {
        const res = await fetch(`${url}${apiPath}`);
        assert.equal(res.status, 404, `Expected 404 for ${apiPath}`);
        assert.match(res.headers.get('content-type') || '', /application\/json/);
      }
    } finally {
      await handle.close();
    }
  });

  it('produces split Vite chunks under 500 kB with absolute base "/" paths', async (t) => {
    const indexPath = path.join(WEB_DIST_DIR, 'index.html');
    const assetsDir = path.join(WEB_DIST_DIR, 'assets');
    if (!existsSync(indexPath) || !existsSync(assetsDir)) {
      t.skip('web/dist not built yet');
      return;
    }

    const html = await readFile(indexPath, 'utf8');
    assert.match(html, /src="\/assets\/index-[^"]+\.js"/, 'Expected absolute /assets/ entry script');
    assert.ok(
      !html.includes('vendor-xyflow'),
      'index.html must not eagerly preload vendor-xyflow on initial entry',
    );

    const files = await readdir(assetsDir);
    const jsFiles = files.filter((f) => f.endsWith('.js'));
    assert.ok(jsFiles.length >= 10, `Expected split lazy JS chunks, found ${jsFiles.length}`);
    assert.ok(
      jsFiles.some((f) => f.startsWith('vendor-xyflow-')),
      'Expected dedicated vendor-xyflow chunk',
    );
    assert.ok(
      jsFiles.some((f) => f.startsWith('CanvasPage-')),
      'Expected lazy CanvasPage chunk',
    );
    assert.ok(
      jsFiles.some((f) => f.startsWith('StoryboardPage-')),
      'Expected lazy StoryboardPage chunk',
    );
    assert.ok(
      jsFiles.some((f) => f.startsWith('SettingsCenter-')),
      'Expected lazy SettingsCenter chunk',
    );
    assert.ok(
      jsFiles.some((f) => f.startsWith('PricingModal-')),
      'Expected lazy PricingModal chunk',
    );

    for (const file of jsFiles) {
      const info = await stat(path.join(assetsDir, file));
      assert.ok(
        info.size < 500 * 1024,
        `Chunk ${file} is ${(info.size / 1024).toFixed(1)} kB (exceeds 500 kB limit)`,
      );
    }
  });

  it('shows covers for templates and projects, including empty projects and missing images', async (t) => {
    if (!existsSync(path.join(WEB_DIST_DIR, 'index.html')) || !existsSync(CHROME_PATH)) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }
    const dir = await makeTempDir('opentv-covers-');
    const handle = await createServer({
      projectsDir: path.join(dir, 'projects'),
      configPath: path.join(dir, 'config.json'),
      templatesPath: path.join(dir, 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      enableWatcher: false,
      writeRuntimeState: false,
    });
    const browser = await puppeteer.launch({ executablePath: CHROME_PATH, headless: true, args: ['--no-sandbox', '--accept-lang=zh-CN,zh'] });
    try {
      for (const id of ['empty', 'missing', 'original']) {
        await handle.store.createProject({ id, name: id === 'original' ? id : 'Same title' });
      }
      await handle.store.updateProject('missing', { coverAssetPath: 'assets/images/missing.jpg' });
      await handle.store.saveAssetBuffer('original', {
        buffer: await readFile(path.join(WEB_DIST_DIR, 'stills', 'neon-rain.webp')),
        filename: 'original.webp',
        kind: 'image',
      });
      const generated = await handle.store.saveAssetBuffer('original', {
        buffer: await readFile(path.join(WEB_DIST_DIR, 'stills', 'project-film.webp')),
        filename: 'generated.webp',
        kind: 'image',
        source: 'generated',
      });
      const saved = await handle.templateStore.saveTemplate({ id: 'saved', name: 'My template', nodes: [], edges: [] });
      const prism = { ...saved, source: 'prism', category: 'short-drama' };
      t.mock.method(handle.templateStore, 'listTemplates', async () => [
        saved,
        { ...prism, id: 'tpl-short-drama-9x16', name: '都市悬疑短剧' },
        { ...prism, id: 'repeat', name: 'Second cut', coverImageUrl: '/covers/neon-rain.jpg' },
        { ...prism, id: 'repeat-title', name: 'Second cut', coverImageUrl: '/stills/neon-rain.webp' },
      ]);
      const { url } = await handle.listen(0, '127.0.0.1');
      const page = await browser.newPage();
      await page.evaluateOnNewDocument(() => localStorage.setItem('opentv.locale', 'en-US'));
      await page.setViewport({ width: 1440, height: 1550 });
      const waitForGenerated = () => page.waitForFunction(src =>
        document.querySelector('[data-testid="project-card-original"] img')?.getAttribute('src') === src,
      {}, generated.url);
      const covers = async (selector: string, count: number) => {
        await page.waitForFunction((query, expected) => {
          const images = [...document.querySelectorAll<HTMLImageElement>(query)];
          return images.length === expected && images.every((img) => img.complete && img.naturalWidth > 0);
        }, { timeout: 8000 }, selector, count);
        return page.$$eval(selector, (images) => images.map((img) => img.getAttribute('src')!).sort());
      };
      await page.goto(url);
      await page.click('[data-testid="nav-projects"]');
      await waitForGenerated();
      const projects = await covers('.otv-media-stage img', 3);
      assert.ok(projects.includes(generated.url!));
      assert.equal(await page.$('.otv-project-open :is(button, a)'), null);
      assert.equal(await page.$$eval('.otv-project-open time[datetime][title]', times => times.length), 3);
      await page.focus('.otv-project-open');
      for (const selector of ['a[download]', 'button']) {
        await page.keyboard.press('Tab');
        assert.ok(await page.evaluate(s => document.activeElement?.matches('.otv-project-actions ' + s), selector));
      }
      assert.equal(projects.filter((src) => src.startsWith('/stills/project-')).length, 2);
      await page.click('[data-testid="nav-home"]');
      const featured = await covers('.otv-featured-card img', 10);
      assert.equal(new Set(featured).size, featured.length - 1);
      const sources = await page.$$eval('.otv-featured-card img', imgs => imgs.map(img => img.getAttribute('src')));
      assert.ok(sources.every((src, i) => i === 0 || src !== sources[i - 1]));
      assert.ok(featured.every((src) => !src.startsWith('/stills/project-')));
      const captions = await page.$$eval('.otv-featured-copy', (cards) =>
        cards.map((card) => ({ title: card.querySelector('h3')?.textContent, details: card.querySelector('span')?.textContent })),
      );
      assert.equal(captions.length, featured.length);
      assert.match(captions[0].title ?? '', /^Neon Rain/);
      assert.equal(captions.filter(card => card.title === 'Second cut').length, 2);
      assert.ok(captions.every((card, i) => i === 0 || card.title !== captions[i - 1].title));
      for (const { title, details } of captions) {
        assert.ok(title?.trim());
        assert.match(details ?? '', /^\d+ (节点|nodes) · .+ · .+/);
      }
      await page.click('.otv-featured-tab:last-child');
      assert.equal((await covers('.otv-featured-card img', 2)).length, 2);
      await page.click('.otv-featured-header > button');
      await page.waitForSelector('[data-testid="remix-template-saved"]');
      const library = await covers('.otv-featured-card img', featured.length);
      assert.deepEqual(library, featured);
      await page.goto(`${url}/projects`);
      await waitForGenerated();
      assert.deepEqual(await covers('.otv-media-stage img', 3), projects);
    } finally {
      await browser.close();
      await handle.close();
    }
  });

  async function eventServer() {
    const dir = await makeTempDir('opentv-sse-shutdown-');
    return createServer({
      port: 0, host: '127.0.0.1', projectsDir: path.join(dir, 'projects'),
      configPath: path.join(dir, 'config.json'), templatesPath: path.join(dir, 'templates.json'),
      enableWatcher: false, writeRuntimeState: false,
    });
  }

  it('immediately releases an event subscription if the client already aborted', async () => {
    const handle = await eventServer();
    const initial = eventBus.subscriberCount;
    const response = await handle.app.request(`${standaloneApiPrefix}/events`, { signal: AbortSignal.abort() });
    try {
      assert.equal(response.status, 200);
      assert.equal(eventBus.subscriberCount, initial);
      assert.match(await response.text(), /event: connected/);
    } finally {
      if (!response.bodyUsed) await response.body?.cancel();
      await handle.close();
    }
  });

  async function assertShutdownWithStreams(
    handle: Awaited<ReturnType<typeof eventServer>>, endpoints: string[],
  ) {
    const clients = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const { url } = await handle.listen();
      const readers = await Promise.all(endpoints.map(async endpoint => {
        const response = await fetch(url + endpoint, { signal: clients.signal });
        assert.equal(response.status, 200);
        const reader = response.body!.getReader();
        assert.ok(!(await reader.read()).done);
        return reader;
      }));
      // A hidden Electron window keeps its HTTP streams open until after
      // shutdown. They must finish before the 3.5 s forced-stop deadline.
      await Promise.race([
        Promise.all([handle.close(), ...readers.map(async reader => {
          while (!(await reader.read()).done) { /* drain queued events */ }
        })]),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('SSE delayed shutdown')), 2500);
        }),
      ]);
      assert.equal(handle.server.listening, false);
    } finally {
      clearTimeout(timer);
      clients.abort();
      if (handle.server.listening) await handle.close();
    }
  }

  it('stops the sidecar with project and session event streams still open', async () => {
    const handle = await eventServer();
    const { project, canvas } = await handle.store.createProject({ name: 'Shutdown' });
    const session = await handle.agentRuntime.createSession(project.id, { canvasId: canvas.id });
    await assertShutdownWithStreams(handle, [standaloneApiPrefix, hostedApiPrefix].flatMap(prefix => [
      `${prefix}/events`, `${prefix}/projects/${project.id}/agent/sessions/${session.id}/events`,
    ]));
  });

  it('stops the sidecar with an external MCP event stream still open', async () => {
    await assertShutdownWithStreams(await eventServer(), ['/mcp']);
  });

  it('protects a failed canvas edit on switch, reload and close until retry succeeds', async t => {
    const chrome = resolveChromeBinary();
    if (!chrome || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
      return t.skip('Requires built web/dist and local Chrome binary');
    }
    const dir = await makeTempDir('opentv-save-');
    const handle = await createServer({
      port: 0, host: '127.0.0.1',
      projectsDir: path.join(dir, 'projects'),
      configPath: path.join(dir, 'config.json'),
      templatesPath: path.join(dir, 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      enableWatcher: false,
    });
    const { project, canvas } = await handle.store.createProject({ name: 'Save test' });
    await handle.store.addNode(project.id, canvas.id, {
      type: 'text', position: { x: 240, y: 175 }, data: { label: 'Text', prompt: 'Local test' },
    });
    const other = await handle.store.createCanvas(project.id, { name: 'Second' });
    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await puppeteer.launch({
      executablePath: chrome, headless: true, args: ['--no-sandbox', '--disable-gpu'],
    });
    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 1520, height: 900 });
      const path = buildWorkspacePath(project.id, 'canvas', canvas.id);
      const endpoint = `${standaloneApiPrefix}/projects/${project.id}/canvases/${canvas.id}`;
      await page.evaluateOnNewDocument(() => {
        Object.assign(window, {
          __OPENTV_DESKTOP__: {
            subscribeMenuActions(callback: (action: string) => void) {
              const listener = (event: Event) => callback((event as CustomEvent).detail);
              window.addEventListener('test-menu', listener);
              return () => window.removeEventListener('test-menu', listener);
            },
          },
        });
      });
      const menu = (detail: string) => page.evaluate(action => {
        window.dispatchEvent(new CustomEvent('test-menu', { detail: action }));
      }, detail);
      let failRead = false;
      let failCreate = false;
      let offline = true;
      await page.setRequestInterception(true);
      page.on('request', request => {
        if (failRead && request.method() === 'GET' && request.url().endsWith(endpoint)) {
          return void request.respond({ status: 503, body: '{}' });
        }
        if (failCreate && request.method() === 'POST' && request.url().endsWith(`${standaloneApiPrefix}/projects`)) {
          return void request.respond({ status: 503, body: '{}' });
        }
        if (offline && request.method() === 'PUT' && request.url().endsWith(endpoint)) {
          void request.respond({ status: 503, body: '{}' });
        } else void request.continue();
      });
      const prompts: string[] = [];
      const expectPrompt = async (action: () => Promise<unknown>) => {
        const dismissed = Promise.withResolvers<void>();
        const timer = setTimeout(() => dismissed.reject(new Error('Missing leave prompt')), 5000);
        page.once('dialog', dialog => {
          prompts.push(dialog.type());
          void dialog.dismiss().then(dismissed.resolve, dismissed.reject);
        });
        try {
          await Promise.all([action(), dismissed.promise]);
        } finally {
          clearTimeout(timer);
        }
      };
      const input = '.otv-node-clean-textarea';
      const retry = '[data-testid="retry-canvas-save"]';
      const switchTab = () => page.click('.otv-canvas-tab:not(.active)');
      await page.goto(url + path);
      await page.waitForSelector(input);
      await page.click(input);
      await page.$eval(input, e => (e as HTMLTextAreaElement).select());
      await page.keyboard.type('QA CHANGED');
      await page.waitForSelector(retry);
      // Cancelling the save prompt after confirming deletion must leave
      // the active canvas and its pending edit intact.
      await page.click('[data-testid="canvas-switcher-btn"]');
      const deleteButton = `[data-testid="delete-canvas-btn-${canvas.id}"]`;
      await page.waitForSelector(deleteButton);
      await page.click(deleteButton);
      const confirmDelete = '[data-testid="delete-canvas-confirm-dialog-confirm"]';
      await page.waitForSelector(confirmDelete);
      await expectPrompt(() => page.click(confirmDelete));
      await page.waitForSelector(confirmDelete, { hidden: true });
      assert.equal(await page.$eval(input, e => (e as HTMLTextAreaElement).value), 'QA CHANGED');
      assert.equal((await handle.store.getCanvas(project.id, canvas.id)).id, canvas.id);
      await expectPrompt(switchTab);
      await expectPrompt(async () => {
        await page.keyboard.down('Control');
        await page.keyboard.press(',');
        await page.keyboard.up('Control');
      });
      await expectPrompt(() => menu('open-settings'));
      await expectPrompt(() => menu('new-project'));
      await menu('link-folder');
      await page.waitForSelector('[data-testid="link-folder-modal"]');
      await page.keyboard.press('Escape');
      await page.waitForSelector('[data-testid="link-folder-modal"]', { hidden: true });
      assert.equal(new URL(page.url()).pathname, path);
      await expectPrompt(() => page.click('.otv-tab-pill.active .otv-tab-close'));
      await expectPrompt(() => page.evaluate(() => location.reload()));
      await expectPrompt(() => page.close({ runBeforeUnload: true }));
      let discard = false;
      page.on('dialog', dialog => {
        prompts.push(dialog.type());
        void (discard ? dialog.accept() : dialog.dismiss());
      });
      assert.deepEqual(prompts, [...Array(6).fill('confirm'), 'beforeunload', 'beforeunload']);
      assert.equal(await page.$eval(input, e => (e as HTMLTextAreaElement).value), 'QA CHANGED');
      offline = false;
      await page.click(retry);
      await page.waitForSelector(retry, { hidden: true });
      await switchTab();
      await page.waitForFunction(id => location.pathname.endsWith('/' + id), {}, other.id);
      await page.waitForSelector(input, { hidden: true });
      await switchTab();
      await page.waitForSelector(input);
      assert.equal(await page.$eval(input, e => (e as HTMLTextAreaElement).value), 'QA CHANGED');
      // A healthy navigation must flush immediately, even before debounce.
      await page.click(input);
      await page.$eval(input, e => (e as HTMLTextAreaElement).select());
      await page.keyboard.type('final');
      await switchTab();
      await page.waitForSelector(input, { hidden: true });
      const persisted = await handle.store.getCanvas(project.id, canvas.id);
      assert.equal(persisted.nodes[0].data.prompt, 'final');
      assert.equal(prompts.length, 8);

      // Closing the newly created project reactivates the old tab from cache.
      await switchTab();
      await page.waitForSelector(input);
      await page.click(input);
      offline = true;
      await page.keyboard.type('discard me');
      await page.waitForSelector(retry);
      discard = true;
      failCreate = true;
      const failed = page.waitForResponse(r => r.url().endsWith(`${standaloneApiPrefix}/projects`) && r.status() === 503);
      await menu('new-project');
      await failed;
      await page.waitForFunction(() =>
        document.querySelector<HTMLTextAreaElement>('.otv-node-clean-textarea')?.value === 'final');
      assert.equal(new URL(page.url()).pathname, path);
      failCreate = false;
      await page.click(input);
      await page.keyboard.type('discard again');
      await page.waitForSelector(retry);
      await page.click('[data-testid="tab-add-project-btn"]');
      await page.waitForSelector('.otv-tab-pill:not(.active)');
      await page.waitForSelector(input, { hidden: true });
      await page.click('.otv-tab-pill.active .otv-tab-close');
      await page.waitForFunction(id => location.pathname.includes('/' + id + '/'), {}, project.id);
      await page.waitForSelector(input);
      assert.equal(await page.$eval(input, e => (e as HTMLTextAreaElement).value), 'final');
      assert.deepEqual(prompts.slice(8), ['confirm', 'confirm']);

      // Settings keeps the same active ids. A failed discard GET must not
      // resurrect the rejected edit on back navigation.
      await page.click(input);
      await page.keyboard.type('discard settings');
      await page.waitForSelector(retry);
      failRead = true;
      const rejected = page.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === 'GET' && r.status() === 503);
      await menu('open-settings');
      await rejected;
      await page.waitForFunction(() => location.pathname.startsWith('/settings'));
      await page.waitForSelector(input, { hidden: true });
      failRead = false;
      await page.goBack();
      await page.waitForSelector(input);
      assert.equal(await page.$eval(input, e => (e as HTMLTextAreaElement).value), 'final');
    } finally {
      await browser.close();
      await handle.close();
    }
  });

  it('serializes overlapping edits, automatically recovers after 1/2/4 s and closes silently', async t => {
    const chrome = resolveChromeBinary();
    if (!chrome || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
      return t.skip('Requires built web/dist and local Chrome binary');
    }
    const dir = await makeTempDir('opentv-interleave-');
    const handle = await createServer({
      port: 0, host: '127.0.0.1', projectsDir: path.join(dir, 'projects'),
      configPath: path.join(dir, 'config.json'), templatesPath: path.join(dir, 'templates.json'),
      webDistDir: WEB_DIST_DIR, enableWatcher: false,
    });
    const { project, canvas } = await handle.store.createProject({ name: 'Interleaved edits' });
    await handle.store.addNode(project.id, canvas.id, {
      type: 'text', position: { x: 240, y: 175 }, data: { label: 'Text', prompt: 'old' },
    });
    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
    const release = Promise.withResolvers<void>();
    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 1520, height: 900 });
      const endpoint = `${standaloneApiPrefix}/projects/${project.id}/canvases/${canvas.id}`;
      const attempts: string[] = [];
      const timestamps: number[] = [];
      const dialogs: string[] = [];
      page.on('dialog', dialog => {
        dialogs.push(dialog.type());
        void dialog.accept();
      });
      await page.setRequestInterception(true);
      page.on('request', async request => {
        if (request.method() !== 'PUT' || !request.url().endsWith(endpoint)) {
          return void request.continue();
        }
        const attempt = attempts.push(JSON.parse(request.postData()!).nodes[0].data.prompt);
        timestamps.push(Date.now());
        if (attempt === 1) return void release.promise.then(() => request.continue());
        if (attempt > 1 && attempt < 5) await request.respond({ status: 503, body: '{}' });
        else await request.continue();
      });
      await page.goto(url + buildWorkspacePath(project.id, 'canvas', canvas.id));
      const input = '.otv-node-clean-textarea';
      await page.waitForSelector(input);
      await page.click(input);
      const edit = async (value: string) => {
        await page.$eval(input, el => (el as HTMLTextAreaElement).select());
        await page.keyboard.type(value);
      };
      const first = page.waitForRequest(r => r.method() === 'PUT' && r.url().endsWith(endpoint));
      await edit('first');
      await first;
      await edit('intermediate');
      await new Promise(resolve => setTimeout(resolve, 350));
      await edit('latest');
      assert.deepEqual(attempts, ['first']);
      release.resolve();
      const retry = '[data-testid="retry-canvas-save"]';
      await page.waitForSelector(retry);
      await page.waitForSelector(retry, { hidden: true });
      assert.deepEqual(attempts, ['first', 'latest', 'latest', 'latest', 'latest']);
      for (const [i, delay] of [1000, 2000, 4000].entries()) {
        assert.ok(timestamps[i + 2] - timestamps[i + 1] >= delay - 100);
      }
      assert.equal(await page.$eval(input, el => (el as HTMLTextAreaElement).value), 'latest');
      const persisted = await handle.store.getCanvas(project.id, canvas.id);
      assert.equal(persisted.nodes[0].data.prompt, 'latest');

      // The server advances independently of SSE before the next PUT. The
      // existing revision check must preserve both local text and job output.
      const base = persisted.nodes[0];
      await handle.store.updateCanvas(project.id, canvas.id, { nodes: [
        { ...base, data: { ...base.data, outputText: 'job output' } },
        { ...base, id: 'agent-added', position: { x: 720, y: 175 } },
      ] });
      const conflict = page.waitForResponse(r => r.url().endsWith(endpoint) && r.status() === 409);
      const recovered = page.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === 'PUT' && r.ok());
      await edit('local text');
      await conflict;
      await recovered;
      await page.waitForFunction(() => document.querySelectorAll('.otv-node-clean-textarea').length === 2);
      const merged = await handle.store.getCanvas(project.id, canvas.id);
      assert.equal(merged.nodes[0].data.prompt, 'local text');
      assert.equal(merged.nodes[0].data.outputText, 'job output');
      assert.equal(merged.nodes[1].id, 'agent-added');
      const closed = new Promise<void>(resolve => page.once('close', () => resolve()));
      await page.close({ runBeforeUnload: true });
      await closed;
      assert.deepEqual(dialogs, []);
    } finally {
      release.resolve();
      await browser.close();
      await handle.close();
    }
  });

  it('shows canvas tooltips for collapsed labels and hides them when labels return', async (t) => {
    const executablePath = resolveChromeBinary();
    if (!executablePath || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
      return t.skip('Requires built web/dist and local Chrome binary');
    }
    const dir = await makeTempDir('opentv-tooltips-');
    const handle = await createServer({
      projectsDir: path.join(dir, 'projects'),
      configPath: path.join(dir, 'config.json'),
      templatesPath: path.join(dir, 'templates.json'),
      webDistDir: WEB_DIST_DIR, enableWatcher: false, writeRuntimeState: false,
    });
    const { project, canvas } = await handle.store.createProject({ name: 'Tooltips' });
    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await puppeteer.launch({ executablePath, args: ['--no-sandbox'] });
    t.after(async () => {
      await browser.close();
      await handle.close();
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.setViewport({ width: 1320, height: 800 });
    await page.evaluateOnNewDocument(() => localStorage.setItem('opentv.locale', 'en-US'));
    await page.goto(url + buildWorkspacePath(project.id, 'canvas', canvas.id), { waitUntil: 'domcontentloaded' });
    const jobs = '.otv-subbar-jobs-pill';
    const pricing = '[data-testid="open-pricing-btn"]';
    const tip = '.otv-icon-tooltip:popover-open';
    await page.waitForSelector(pricing, { visible: true });
    for (const [selector, label] of [
      ['.otv-subbar-sync-pill', 'Synced'],
      [jobs, 'Jobs'],
      [pricing, 'Upgrade'],
      ['.otv-subbar-icon-pill.otv-badge', 'Model Manager'],
      ['.otv-row2-right [data-odui-component="avatar"]', 'Account menu'],
    ]) {
      await page.hover(selector);
      await page.waitForSelector(tip);
      assert.equal(await page.$eval(tip, el => el.textContent), label);
    }
    await page.mouse.move(0, 0);
    await page.focus(jobs);
    await page.keyboard.press('Tab');
    await page.waitForSelector(tip);
    assert.equal(await page.$eval(tip, el => el.textContent), 'Upgrade');
    await page.keyboard.press('Escape');
    assert.equal(await page.$(tip), null);

    await page.setViewport({ width: 1321, height: 800 });
    await page.hover(pricing);
    assert.equal(await page.$eval(pricing, el => (el as HTMLElement).innerText), 'Upgrade');
    // Native titles are suppressed immediately while a delegated tooltip is pending.
    assert.equal(await page.$eval(pricing, el => el.getAttribute('title')), 'Upgrade');
    assert.equal(await page.$(tip), null);
  });

  it('supports deep-link reload, browser back/forward, lazy chunk loading, and 404 in headless Chrome', async (t) => {
    const indexPath = path.join(WEB_DIST_DIR, 'index.html');
    if (!existsSync(indexPath) || !existsSync(CHROME_PATH)) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }

    const projectsRoot = await makeTempDir('opentv-router-e2e-proj-');
    const cfgDir = await makeTempDir('opentv-router-e2e-cfg-');

    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: projectsRoot,
      configPath: path.join(cfgDir, 'config.json'),
      templatesPath: path.join(cfgDir, 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      enableWatcher: false,
    });

    const { project, canvas: canvas1 } = await handle.store.createProject({
      name: 'Router Test Drama',
      kind: 'short-drama',
      aspectRatio: '9:16',
    });
    await handle.store.addNode(project.id, canvas1.id, {
      type: 'text',
      position: { x: 120, y: 120 },
      data: { label: '开场剧本', prompt: '测试深度链接与路由刷新' },
    });
    const canvas2 = await handle.store.createCanvas(project.id, { name: '画布 2' });
    await handle.store.addNode(project.id, canvas2.id, {
      type: 'image',
      position: { x: 160, y: 140 },
      data: { label: '画布2图片', prompt: 'Second canvas image node' },
    });

    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await puppeteer.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: ['--no-sandbox', '--accept-lang=zh-CN,zh', '--disable-setuid-sandbox', '--disable-gpu'],
    });

    const pageErrors: string[] = [];
    const http500s: string[] = [];
    const requestedAssets: string[] = [];

    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 1366, height: 860 });

      page.on('pageerror', (err) => {
        pageErrors.push(err instanceof Error ? err.message : String(err));
      });
      page.on('response', (res) => {
        if (res.status() >= 500) {
          http500s.push(`${res.status()} ${res.url()}`);
        }
        const parsedUrl = new URL(res.url());
        if (parsedUrl.pathname.startsWith('/assets/')) {
          requestedAssets.push(parsedUrl.pathname);
        }
      });

      // 1. Load Home `/` and assert History URL (no `#`) and xyflow is NOT loaded yet
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });
      const initialLoc = await page.evaluate(() => ({
        pathname: window.location.pathname,
        hash: window.location.hash,
      }));
      assert.equal(initialLoc.pathname, '/');
      assert.equal(initialLoc.hash, '');
      assert.ok(
        !requestedAssets.some((p) => p.includes('vendor-xyflow') || p.includes('CanvasPage')),
        `Expected Home route not to load xyflow/CanvasPage, saw: ${requestedAssets.join(', ')}`,
      );

      // 2. Navigate via sidebar NavLinks -> URLs update cleanly without `#`
      await page.click('[data-testid="nav-mcp"]');
      await page.waitForSelector('[data-testid="mcp-hub-view"]', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), '/mcp-hub');
      assert.equal(await page.evaluate(() => window.location.hash), '');

      // Reload directly on `/mcp-hub` (critical check: must not clash with backend `/mcp` protocol endpoint)
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="mcp-hub-view"]', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), '/mcp-hub');

      await page.click('[data-testid="nav-plugins"]');
      await page.waitForSelector('[data-testid="plugins-view"]', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), '/plugins');
      assert.equal(await page.evaluate(() => window.location.hash), '');

      // Reload directly on `/plugins`
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="plugins-view"]', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), '/plugins');

      // Reload directly on `/assets` (critical check: must not clash with `/assets/*` static files)
      await page.goto(`${url}/assets`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="assets-view"]', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), '/assets');

      // 3. Direct deep-link visit to `/projects/:projectId` redirects to `/projects/:projectId/canvas/:canvasId`
      await page.goto(`${url}/projects/${encodeURIComponent(project.id)}`, {
        waitUntil: 'domcontentloaded',
        timeout: 20_000,
      });
      await page.waitForSelector('.react-flow__node', { timeout: 15_000 });
      const redirectedPath = await page.evaluate(() => window.location.pathname);
      assert.match(
        redirectedPath,
        new RegExp(`^/projects/${project.id}/canvas/[^/]+$`),
        `Expected redirect to concrete canvas path, got ${redirectedPath}`,
      );
      assert.ok(
        requestedAssets.some((p) => p.includes('vendor-xyflow')),
        'Expected vendor-xyflow chunk to load lazily when entering canvas workspace',
      );

      // 4. Deep-link visit + reload on `/projects/:id/canvas/:canvas2`
      const canvas2Path = `/projects/${project.id}/canvas/${canvas2.id}`;
      await page.goto(`${url}${canvas2Path}`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('.react-flow__node', { timeout: 15_000 });
      await page.waitForFunction(
        () => (document.querySelector('.react-flow__node')?.textContent || '').includes('画布2图片'),
        { timeout: 10_000 },
      );

      // Reload on deep canvas route
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('.react-flow__node', { timeout: 15_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), canvas2Path);
      const titleVal = await page.$eval(
        '[data-testid="project-title-input"]',
        (el) => (el as HTMLInputElement).value,
      );
      assert.equal(titleVal, 'Router Test Drama');

      // 5. Switch to Storyboard via CanvasBottomBar -> URL updates, reload works, Back/Forward syncs!
      await page.evaluate(() => {
        const btns = [...document.querySelectorAll('.otv-canvas-bottom-bar button')];
        const switcher = btns.find((b) => (b.textContent || '').includes('节点画布'));
        (switcher as HTMLButtonElement | undefined)?.click();
      });
      await page.waitForSelector('.otv-canvas-bottom-bar .otv-popover', { timeout: 5_000 });
      await page.evaluate(() => {
        const btns = [...document.querySelectorAll('.otv-canvas-bottom-bar .otv-popover button')];
        const sb = btns.find((b) => (b.textContent || '').includes('故事板'));
        (sb as HTMLButtonElement | undefined)?.click();
      });
      await page.waitForSelector('.otv-storyboard', { timeout: 10_000 });
      const storyboardPath = `/projects/${project.id}/storyboard/${canvas2.id}`;
      assert.equal(await page.evaluate(() => window.location.pathname), storyboardPath);

      // Reload directly on Storyboard deep link
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('.otv-storyboard', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), storyboardPath);

      // Navigate back to Canvas via browser History back -> store & view sync cleanly
      await page.evaluate(() => window.history.back());
      await page.waitForSelector('.react-flow__node', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), canvas2Path);

      // Switch to Canvas 1 via CanvasSubBar tab, then verify Back/Forward restores Canvas 2 & Canvas 1 nodes
      await page.evaluate(() => {
        const tabs = [...document.querySelectorAll('.otv-canvas-tab')];
        const firstTab = tabs.find((el) => !el.classList.contains('active'));
        (firstTab as HTMLButtonElement | undefined)?.click();
      });
      await page.waitForFunction(
        (expected) => window.location.pathname === expected,
        { timeout: 10_000 },
        `/projects/${project.id}/canvas/${canvas1.id}`,
      );
      await page.waitForFunction(
        () => (document.querySelector('.react-flow__node')?.textContent || '').includes('开场剧本'),
        { timeout: 10_000 },
      );

      await page.evaluate(() => window.history.back());
      await page.waitForFunction(
        (expected) => window.location.pathname === expected,
        { timeout: 10_000 },
        canvas2Path,
      );
      await page.waitForFunction(
        () => (document.querySelector('.react-flow__node')?.textContent || '').includes('画布2图片'),
        { timeout: 10_000 },
      );

      await page.evaluate(() => window.history.forward());
      await page.waitForFunction(
        (expected) => window.location.pathname === expected,
        { timeout: 10_000 },
        `/projects/${project.id}/canvas/${canvas1.id}`,
      );
      await page.waitForFunction(
        () => (document.querySelector('.react-flow__node')?.textContent || '').includes('开场剧本'),
        { timeout: 10_000 },
      );

      // 6. Lazy-loaded Settings Center route (`/settings/general` -> `/settings/providers`) opens on demand, survives reload, and returns cleanly
      await page.click('[data-testid="rail-settings-btn"]');
      await page.waitForSelector('[data-testid="settings-modal"]', { timeout: 10_000 });
      await page.click('[data-testid="settings-nav-models"]');
      assert.equal(await page.evaluate(() => window.location.pathname), '/settings/providers');
      assert.ok(
        requestedAssets.some((p) => p.includes('SettingsCenter') || p.includes('SettingsPage')),
        'Expected SettingsCenter chunk to load lazily when opened',
      );
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="settings-modal"]', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), '/settings/providers');
      await page.click('[data-testid="settings-go-back"]');
      await page.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });

      // Also verify lazy overlay modal (PricingModal) loads on demand
      await page.click('[data-testid="nav-home"]');
      await page.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });
      await page.evaluate(() => {
        const btns = [...document.querySelectorAll('.otv-home-sidebar button')];
        const memberBtn = btns.find((b) => (b.textContent || '').includes('会员'));
        (memberBtn as HTMLButtonElement | undefined)?.click();
      });
      await page.waitForSelector('[data-testid="pricing-modal"]', { timeout: 10_000 });
      assert.ok(
        requestedAssets.some((p) => p.includes('PricingModal')),
        'Expected PricingModal chunk to load lazily when opened',
      );
      await page.keyboard.press('Escape');

      // 7. Unknown route renders friendly 404 page and links back to `/`
      await page.goto(`${url}/does/not/exist/route`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="not-found-page"]', { timeout: 10_000 });
      await page.click('[data-testid="not-found-home-link"]');
      await page.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), '/');

      // 8. Invalid project deep link and malformed encoding show graceful workspace error state (no crash)
      await page.goto(`${url}/projects/nonexistent-project-404/canvas/canvas-1`, {
        waitUntil: 'domcontentloaded',
        timeout: 20_000,
      });
      await page.waitForSelector('[data-testid="workspace-not-found"]', { timeout: 10_000 });

      await page.goto(`${url}/projects/%E0%A4%A/canvas`, {
        waitUntil: 'domcontentloaded',
        timeout: 20_000,
      });
      await page.waitForSelector('[data-testid="workspace-not-found"]', { timeout: 10_000 });

      // 9. Closing the only open project tab returns cleanly to `/`
      await page.goto(`${url}${canvas2Path}`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('.react-flow__node', { timeout: 15_000 });
      await page.click('.otv-row1-tabs [role="tab"] .otv-tab-close');
      await page.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), '/');

      assert.equal(pageErrors.length, 0, `Uncaught page errors: ${pageErrors.join('\n')}`);
      assert.equal(http500s.length, 0, `Unexpected HTTP 500s: ${http500s.join('\n')}`);
    } finally {
      await browser.close();
      await handle.close();
    }
  });

  it('OPEND-7064: keeps PricingModal cost banner and scrollable modal cards unclipped across locales and viewports', async (t) => {
    const indexPath = path.join(WEB_DIST_DIR, 'index.html');
    const chromeBinary = resolveChromeBinary();
    if (!existsSync(indexPath) || !chromeBinary) {
      t.skip('Requires built web/dist and local Chrome/Chromium binary');
      return;
    }

    const projectsRoot = await makeTempDir('opentv-pricing-banner-proj-');
    const cfgDir = await makeTempDir('opentv-pricing-banner-cfg-');

    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: projectsRoot,
      configPath: path.join(cfgDir, 'config.json'),
      templatesPath: path.join(cfgDir, 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      enableWatcher: false,
    });
    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await puppeteer.launch({
      executablePath: chromeBinary,
      headless: true,
      args: ['--no-sandbox', '--accept-lang=zh-CN,zh', '--disable-setuid-sandbox', '--disable-gpu'],
    });

    try {
      const page = await browser.newPage();

      const cases: Array<{
        locale: 'zh-CN' | 'en-US';
        width: number;
        height: number;
        expectedTitle: string;
        expectedDesc: string;
      }> = [
        {
          locale: 'zh-CN',
          width: 1280,
          height: 760,
          expectedTitle: '影视级 AI 短剧制作，成本直降 80%–90%',
          expectedDesc: '智能优选 MiniMax H3',
        },
        {
          locale: 'zh-CN',
          width: 1280,
          height: 580,
          expectedTitle: '影视级 AI 短剧制作，成本直降 80%–90%',
          expectedDesc: '大幅降低每一集的创作预算',
        },
        {
          locale: 'en-US',
          width: 1280,
          height: 760,
          expectedTitle: 'Cinema-grade AI short dramas at 1/10th the cost',
          expectedDesc: 'Smart routing across MiniMax H3',
        },
        {
          locale: 'zh-CN',
          width: 720,
          height: 640,
          expectedTitle: '影视级 AI 短剧制作，成本直降 80%–90%',
          expectedDesc: 'HappyWan 与 Nano Banana 3',
        },
      ];

      for (const tc of cases) {
        await page.setViewport({ width: tc.width, height: tc.height });
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 });
        await page.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });
        await page.evaluate((loc) => {
          localStorage.setItem('opentv.locale', loc);
        }, tc.locale);
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 20_000 });
        await page.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });

        if (tc.width <= 720) {
          // Compact navigation keeps Membership in the user menu.
          await page.click('[data-testid="sidebar-user-btn"]');
          await page.click('[data-testid="sidebar-membership-btn"]');
        } else {
          await page.click('[data-testid="sidebar-pricing-btn"]');
        }
        await page.waitForSelector('[data-testid="pricing-modal"]', { timeout: 10_000 });

        const perks = await page.$$eval('[data-testid="pricing-modal"] .otv-plan-perks', (lists) =>
          lists.map((list) => [...list.querySelectorAll('li')].map((item) => item.textContent ?? '')),
        );
        assert.deepEqual(perks.map((list) => list.length), [3, 3]);
        for (const perk of perks.flat()) {
          assert.ok(perk.trim());
          assert.equal(/\p{Script=Han}/u.test(perk), tc.locale === 'zh-CN', perk);
        }

        const result = await page.evaluate(() => {
          const body = document.querySelector<HTMLElement>('[data-testid="pricing-modal"] .otv-modal-body');
          if (!body) return null;
          const banner = body.querySelector<HTMLElement>('.otv-member-pass');
          if (!banner) return null;
          const titleRow = banner.querySelector('.otv-member-pass-title');
          const desc = banner.querySelector('.otv-member-pass-desc');
          const icon = banner.querySelector('.otv-member-eyebrow svg');
          const bRect = banner.getBoundingClientRect();
          const tRect = titleRow?.getBoundingClientRect();
          const dRect = desc?.getBoundingClientRect();
          const iRect = icon?.getBoundingClientRect();

          // Verify scrolling works and restores banner cleanly
          const initialScrollH = body.scrollHeight;
          const initialClientH = body.clientHeight;
          body.scrollTop = body.scrollHeight;
          const scrolledTop = body.scrollTop;
          body.scrollTop = 0;

          const planCards = [...body.querySelectorAll('.otv-plan-grid .otv-plan-card')].map((el) => ({
            clientH: (el as HTMLElement).clientHeight,
            scrollH: (el as HTMLElement).scrollHeight,
          }));

          return {
            bodyClientH: initialClientH,
            bodyScrollH: initialScrollH,
            scrolledTop,
            bannerClientH: banner.clientHeight,
            bannerScrollH: banner.scrollHeight,
            bannerTop: bRect.top,
            bannerBottom: bRect.bottom,
            titleText: titleRow?.textContent ?? '',
            descText: desc?.textContent ?? '',
            titleTop: tRect?.top ?? 0,
            titleBottom: tRect?.bottom ?? 0,
            descTop: dRect?.top ?? 0,
            descBottom: dRect?.bottom ?? 0,
            descHeight: dRect?.height ?? 0,
            iconWidth: iRect?.width ?? 0,
            planCards,
          };
        });

        assert.ok(result, `Expected PricingModal banner metrics for ${tc.locale} ${tc.width}x${tc.height}`);
        assert.ok(
          result.titleText.includes(tc.expectedTitle),
          `Expected title "${tc.expectedTitle}", got "${result.titleText}"`,
        );
        assert.ok(
          result.descText.includes(tc.expectedDesc),
          `Expected description "${tc.expectedDesc}", got "${result.descText}"`,
        );
        assert.ok(
          result.bannerClientH >= result.bannerScrollH - 1,
          `Pricing banner is clipped (${tc.locale} ${tc.width}x${tc.height}): clientHeight=${result.bannerClientH}, scrollHeight=${result.bannerScrollH}`,
        );
        assert.ok(
          result.titleTop >= result.bannerTop + 8 && result.titleBottom <= result.bannerBottom - 8,
          `Pricing banner title is misaligned or clipped (${tc.locale} ${tc.width}x${tc.height})`,
        );
        assert.ok(
          result.descHeight > 12 && result.descTop >= result.titleBottom && result.descBottom <= result.bannerBottom - 8,
          `Pricing banner explanation is clipped or hidden (${tc.locale} ${tc.width}x${tc.height}): desc=[${result.descTop},${result.descBottom}], banner=[${result.bannerTop},${result.bannerBottom}]`,
        );
        assert.ok(result.iconWidth >= 12, `Banner icon collapsed horizontally: width=${result.iconWidth}`);
        assert.ok(
          result.bodyScrollH > result.bodyClientH && result.scrolledTop > 0,
          `Expected PricingModal body to scroll at ${tc.width}x${tc.height}: scrollH=${result.bodyScrollH}, clientH=${result.bodyClientH}, scrolledTop=${result.scrolledTop}`,
        );
        assert.equal(result.planCards.length, 2);
        for (const card of result.planCards) {
          assert.ok(
            card.clientH >= card.scrollH - 1,
            `Plan card clipped inside PricingModal: clientH=${card.clientH}, scrollH=${card.scrollH}`,
          );
        }

        await page.keyboard.press('Escape');
      }

      // At 420px the help cards can fit without scrolling when CJK fonts are absent.
      // Force overflow even with short fallback glyphs and check that the body really scrolls.
      await page.setViewport({ width: 1280, height: 320 });
      await page.click('.otv-home-help-fab');
      await page.waitForSelector('.otv-modal .otv-modal-body .otv-card', { timeout: 10_000 });
      const helpState = await page.evaluate(() => {
        const body = document.querySelector('.otv-modal .otv-modal-body') as HTMLElement;
        const cards = [...body.querySelectorAll(':scope > .otv-card')].map((el) => ({
          clientH: (el as HTMLElement).clientHeight,
          scrollH: (el as HTMLElement).scrollHeight,
        }));
        body.scrollTop = body.scrollHeight;
        return {
          scrolledTop: body.scrollTop,
          bodyClientH: body.clientHeight,
          bodyScrollH: body.scrollHeight,
          cards,
        };
      });
      assert.equal(helpState.cards.length, 3);
      for (const card of helpState.cards) {
        assert.ok(
          card.clientH >= card.scrollH - 1,
          `HelpModal card clipped at 320px viewport: clientH=${card.clientH}, scrollH=${card.scrollH}`,
        );
      }
      assert.ok(
        helpState.bodyScrollH > helpState.bodyClientH && helpState.scrolledTop > 0,
        `Expected HelpModal body to scroll at 320px viewport: scrollH=${helpState.bodyScrollH}, clientH=${helpState.bodyClientH}, scrolledTop=${helpState.scrolledTop}`,
      );
    } finally {
      await browser.close();
      await handle.close();
    }
  });
});
