import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from '../server/index.ts';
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
const CHROME_PATH =
  process.env.CHROME_PATH ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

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
        '/projects',
        '/assets',
        '/assets/',
        '/skills',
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
        assert.equal(res.headers.get('cache-control'), 'no-cache');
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
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu'],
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

      // Navigate to /skills and reload directly
      await page.click('[data-testid="nav-skills"]');
      await page.waitForSelector('[data-testid="skills-view"]', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), '/skills');
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="skills-view"]', { timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.location.pathname), '/skills');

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

      // 6. Lazy-loaded Settings Center route (`/settings/providers`) opens on demand, survives reload, and returns cleanly
      await page.click('[data-testid="header-settings-btn"]');
      await page.waitForSelector('[data-testid="settings-modal"]', { timeout: 10_000 });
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
});
