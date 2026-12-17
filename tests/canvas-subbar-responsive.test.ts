import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './helpers/browser.ts';
import { createServer } from '../server/index.ts';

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

describe('CanvasSubBar Responsive Layout & Overflow Menu', () => {
  async function setup(t: TestContext) {
    const chromePath = resolveChromeBinary();
    if (!chromePath || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }

    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'opentv-subbar-resp-'));
    const server = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: path.join(tmpRoot, 'projects'),
      configPath: path.join(tmpRoot, 'config.json'),
      templatesPath: path.join(tmpRoot, 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      enableWatcher: false,
      writeRuntimeState: false,
      tracking: { spmA: null },
    });

    const browser = await launchBrowser(t, {
      executablePath: chromePath,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    });

    t.after(async () => {
      await browser.close().catch(() => undefined);
      if ('closeAllConnections' in server.server) server.server.closeAllConnections();
      await server.close().catch(() => undefined);
      await rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
    });

    const { url } = await server.listen(0, '127.0.0.1');
    return { server, browser, url };
  }

  it('OPEND-7373 keeps the team, balance and canvas actions reachable at 1280×800 and below', async (t) => {
    const fixture = await setup(t);
    if (!fixture) return;
    const { server, browser, url } = fixture;
    const { project, canvas } = await server.store.createProject({
      name: '16:9 国风赛博漫剧模板 · International Director’s Cut',
      kind: 'comic-drama',
      aspectRatio: '16:9',
    });
    for (const [locale, theme] of [['zh-CN', 'dark'], ['en-US', 'light']]) {
      const account = {
        signedIn: true, displayName: 'Tester', workspaceId: 'test-team', workspaceType: 'team',
        workspaceName: locale === 'zh-CN' ? 'nexu' : 'nexu International Production Studio'.repeat(4),
        billing: { balanceUsd: 371.60 },
      };
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      await page.setRequestInterception(true);
      page.on('request', request => {
        if (new URL(request.url()).pathname.endsWith('/account/status')) {
          void request.respond({ contentType: 'application/json', body: JSON.stringify({ account }) });
        } else {
          void request.continue();
        }
      });
      await page.setViewport({ width: 1280, height: 800 });
      await page.evaluateOnNewDocument((language, color) => {
        localStorage.setItem('opentv.locale', language);
        localStorage.setItem('opentv.theme', color);
      }, locale, theme);
      await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="canvas-sub-bar"]', { visible: true });
      await page.waitForFunction(() => document.querySelector('[data-testid="canvas-cost-pill"]')?.textContent?.includes('$371.60'));
      assert.equal(await page.$eval('html', element => element.dataset.theme), theme);
      assert.equal(await page.$eval('[data-testid="export-settings-btn"]', element => element.textContent),
        locale === 'zh-CN' ? '导出成片' : 'Export video');
      for (const width of [1280, 1005, 581, 580, 375]) {
        await page.setViewport({ width, height: 800 });
        const problems = await page.evaluate(async () => {
          await document.fonts.ready;
          const failures: string[] = [];
          const pill = document.querySelector<HTMLElement>('.otv-row1 [data-testid="canvas-cost-pill"]');
          if (!pill?.innerText.includes('nexu') || !pill.innerText.includes('$371.60')) failures.push('team or balance hidden');
          for (const row of document.querySelectorAll<HTMLElement>('.otv-row1, .otv-row2')) {
            if (row.scrollWidth > row.clientWidth || row.getBoundingClientRect().right > innerWidth) failures.push(row.className);
          }
          const groups = [
            ['[data-testid="project-title-input"]', '[data-testid="tab-switcher-btn"]', '[data-testid="canvas-cost-pill"]'],
            ['.otv-row1-account-pill [data-odui-component="avatar"]', '.otv-row1-team-name', '.otv-row1-cost-amount'],
            ['[data-testid="canvas-switcher-btn"]', ...(innerWidth > 580 ? ['[data-testid="share-bundle-btn"]'] : []),
              '[data-testid="export-settings-btn"]', '[data-testid="canvas-subbar-more-btn"]'],
          ];
          for (const selectors of groups) {
            let previousRight = 0;
            for (const selector of selectors) {
              const element = document.querySelector<HTMLElement>(selector);
              if (!element) {
                failures.push(`missing ${selector}`);
                continue;
              }
              const box = element.getBoundingClientRect();
              const target = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
              const mayEllipsize = element.matches('input') ||
                (element.matches('.otv-row1-team-name') && element.textContent !== 'nexu');
              if (!box.width || box.left < previousRight || box.right > innerWidth ||
                  !(element.closest('button') ?? element).contains(target) ||
                  (!mayEllipsize && element.scrollWidth > element.clientWidth)) failures.push(selector);
              previousRight = box.right;
            }
          }
          return failures;
        });
        assert.deepEqual(problems, [], `${locale} ${theme} ${width}×800: ${problems.join(', ')}`);
        if (width === 1280) {
          await page.click('[data-testid="canvas-cost-pill"]');
          const balance = '[data-testid="canvas-popover-cloud-balance"]';
          await page.waitForSelector(balance, { visible: true });
          assert.ok(await page.$eval(balance, element => {
            const panel = element.closest('[data-testid="canvas-billing-popover"]')!;
            return element.getBoundingClientRect().right <= panel.getBoundingClientRect().right;
          }), 'Team name must not push the balance out of the popover');
          await page.keyboard.press('Escape');
          await page.waitForSelector(balance, { hidden: true });
          await page.click('[data-testid="canvas-subbar-more-btn"]');
          await page.locator('[data-testid="more-menu-save-template"]').click();
          await page.waitForSelector('.otv-popover input', { visible: true });
          await page.keyboard.press('Escape');
          await page.waitForSelector('.otv-popover input', { hidden: true });
        }
      }
      await context.close();
    }
  });

  it('fits cleanly across 1440px–375px viewports with uniform heights and reachable overflow actions', async (t) => {
    const fixture = await setup(t);
    if (!fixture) return;
    const { server, browser, url } = fixture;
    const { project, canvas } = await server.store.createProject({
      name: '新建项目 10 · 无限画布工作台',
      kind: 'short-drama',
      aspectRatio: '9:16',
    });
    await server.store.createCanvas(project.id, { name: '画布 2' });

    const page = await browser.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err instanceof Error ? err.message : String(err)));

    await page.setViewport({ width: 1440, height: 860, deviceScaleFactor: 1 });
    await page.evaluateOnNewDocument(() => {
      localStorage.setItem('opentv.locale', 'zh-CN');
      localStorage.setItem('opentv.theme', 'dark');
    });

    await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}`, {
      waitUntil: 'networkidle2',
      timeout: 20_000,
    });
    await page.waitForSelector('[data-testid="canvas-sub-bar"]', { visible: true, timeout: 10_000 });

    // Empty canvas + collapsed Agent shows the centered quick-input bar, which opens the floating panel in the bottom-right.
    const collapseSelector = 'button[aria-label="收起对话面板"]';
    if (await page.$(collapseSelector)) {
      await page.click(collapseSelector);
    }
    await page.waitForSelector('[data-testid="empty-canvas-agent-bar"]', { visible: true, timeout: 5_000 });
    assert.equal(await page.$('[data-testid="reopen-agent-btn"]'), null);

    await page.click('[data-testid="empty-canvas-agent-bar"]');
    await page.waitForSelector('.otv-agent-floating', { visible: true, timeout: 5_000 });
    await page.waitForFunction(
      () => document.activeElement?.matches('.otv-agent-composer textarea') ?? false,
      { timeout: 5_000 },
    );
    await page.waitForFunction(
      () => (document.querySelector('.otv-agent-floating')?.getAnimations().length ?? 0) === 0,
      { timeout: 5_000 },
    );

    // Collapse again, create a node so the canvas is non-empty, and verify the bottom-right "创作 Agent" orb pill.
    await page.click(collapseSelector);
    await page.waitForSelector('.otv-agent-floating', { hidden: true, timeout: 5_000 });
    await page.waitForSelector('.otv-empty-card', { visible: true, timeout: 5_000 });
    const emptyCards = await page.$$('.otv-empty-card');
    await emptyCards[1].click();
    await page.waitForSelector('.react-flow__node', { visible: true, timeout: 5_000 });
    await page.waitForSelector('[data-testid="reopen-agent-btn"]', { visible: true, timeout: 5_000 });
    await page.waitForFunction(
      () => (document.querySelector('[data-testid="reopen-agent-btn"]')?.getAnimations().length ?? 0) === 0,
      { timeout: 5_000 },
    );

    const viewports = [1440, 1321, 1320, 1180, 900, 740, 640, 520, 375];
    for (const width of viewports) {
      await page.setViewport({ width, height: 860, deviceScaleFactor: 1 });
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );

      const launcher = await page.$eval('[data-testid="reopen-agent-btn"]', (button) => {
        const rect = button.getBoundingClientRect();
        const stage = button.closest('.otv-canvas-stage')?.getBoundingClientRect();
        const bar = document.querySelector('.otv-canvas-bottom-bar')?.getBoundingClientRect();
        const label = button.querySelector<HTMLElement>('.otv-agent-launcher-label');
        const labelVisible = label ? getComputedStyle(label).display !== 'none' : false;
        const orb = button.querySelector('.otv-agent-orb');
        return {
          label: (button as HTMLElement).innerText.trim(),
          accessibleName: button.getAttribute('aria-label'),
          expanded: button.getAttribute('aria-expanded'),
          square: Math.abs(rect.width - rect.height) <= 1,
          inCorner: stage && stage.right - rect.right <= 20 && stage.bottom - rect.bottom <= 20,
          clear: !bar || bar.right <= rect.left,
          reachable: button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)),
          hasOrb: Boolean(orb),
          labelVisible,
          labelText: label?.innerText.trim(),
        };
      });
      assert.ok(launcher.inCorner && launcher.clear && launcher.reachable && launcher.hasOrb,
        `Expected accessible Agent launcher clear of toolbar at ${width}px: ${JSON.stringify(launcher)}`);
      assert.equal(launcher.expanded, 'false');
      assert.match(launcher.accessibleName ?? '', /Agent/);
      if (width > 560) {
        assert.equal(launcher.labelVisible, true);
        assert.match(launcher.labelText ?? '', /Agent/);
      } else {
        assert.equal(launcher.labelVisible, false);
      }

      const exportAction = await page.$eval('[data-testid="export-settings-btn"]', el => ({
        visibleText: (el as HTMLElement).innerText.trim(),
        hasIcon: Boolean(el.querySelector('svg')),
      }));
      assert.ok(exportAction.visibleText, `export-settings-btn must show text at ${width}px`);
      assert.equal(exportAction.hasIcon, false);

      const snapshot = await page.evaluate(() => {
        const subbar = document.querySelector<HTMLElement>('[data-testid="canvas-sub-bar"]');
        const left = document.querySelector<HTMLElement>('.otv-row2-left');
        const right = document.querySelector<HTMLElement>('.otv-row2-right');
        if (!subbar || !left || !right) return null;

        const subbarRect = subbar.getBoundingClientRect();
        const leftRect = left.getBoundingClientRect();
        const rightRect = right.getBoundingClientRect();

        const isVisible = (el: Element | null) => {
          if (!el) return false;
          const style = getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };

        const rightControls = [...right.querySelectorAll<HTMLElement>(':scope > button, :scope > .otv-badge, :scope > [data-odui-component]')];
        const visibleRightControls = rightControls
          .filter(isVisible)
          .map((el) => {
            const r = el.getBoundingClientRect();
            const labelSpan = el.querySelector<HTMLElement>(
              '.otv-subbar-label-actions, .otv-hide-label-md',
            );
            const labelHidden = labelSpan ? getComputedStyle(labelSpan).display === 'none' : false;
            return {
              testId: el.dataset.testid ?? el.className,
              left: r.left,
              right: r.right,
              top: r.top,
              bottom: r.bottom,
              width: r.width,
              height: r.height,
              isIconSquareCandidate:
                el.dataset.oduiComponent === 'icon-button' ||
                (el.dataset.oduiComponent === 'button' && labelHidden),
            };
          });

        const allSubbarControls = [
          ...subbar.querySelectorAll<HTMLElement>('button, input, [data-odui-component="avatar"], .otv-badge'),
        ]
          .filter(isVisible)
          .map((el) => {
            const r = el.getBoundingClientRect();
            return {
              testId: el.dataset.testid ?? el.className,
              left: r.left,
              right: r.right,
              top: r.top,
              bottom: r.bottom,
            };
          });

        const labelMd = document.querySelector<HTMLElement>('.otv-hide-label-md');
        const moreBtn = document.querySelector<HTMLElement>('[data-testid="canvas-subbar-more-btn"]');

        return {
          scrollWidth: subbar.scrollWidth,
          clientWidth: subbar.clientWidth,
          subbarRect: {
            left: subbarRect.left,
            right: subbarRect.right,
            top: subbarRect.top,
            bottom: subbarRect.bottom,
          },
          leftRight: leftRect.right,
          rightLeft: rightRect.left,
          visibleRightControls,
          allSubbarControls,
          labelMdVisible: isVisible(labelMd),
          moreBtnVisible: isVisible(moreBtn),
        };
      });

      assert.ok(snapshot, `Snapshot should exist at ${width}px`);
      const trailingActions = [
        ...(width > 580 ? ['share-bundle-btn'] : []),
        'export-settings-btn',
        ...(snapshot.moreBtnVisible ? ['canvas-subbar-more-btn'] : []),
      ];
      assert.deepEqual(
        snapshot.visibleRightControls.slice(-trailingActions.length).map(ctrl => ctrl.testId),
        trailingActions,
        `Expected Share next to Export and More at the far right at ${width}px`,
      );
      assert.ok(
        snapshot.scrollWidth <= snapshot.clientWidth + 1,
        `SubBar overflowed horizontally at ${width}px: scrollWidth=${snapshot.scrollWidth}, clientWidth=${snapshot.clientWidth}`,
      );
      assert.ok(
        snapshot.leftRight <= snapshot.rightLeft + 1,
        `Left and right clusters collided at ${width}px: left.right=${snapshot.leftRight}, right.left=${snapshot.rightLeft}`,
      );

      for (const ctrl of snapshot.allSubbarControls) {
        assert.ok(
          ctrl.left >= snapshot.subbarRect.left - 1 && ctrl.right <= snapshot.subbarRect.right + 1,
          `Control ${ctrl.testId} clipped horizontally at ${width}px: [${ctrl.left}, ${ctrl.right}] vs [${snapshot.subbarRect.left}, ${snapshot.subbarRect.right}]`,
        );
        assert.ok(
          ctrl.top >= snapshot.subbarRect.top - 1 && ctrl.bottom <= snapshot.subbarRect.bottom + 1,
          `Control ${ctrl.testId} overflowed vertically at ${width}px: [${ctrl.top}, ${ctrl.bottom}] vs [${snapshot.subbarRect.top}, ${snapshot.subbarRect.bottom}]`,
        );
      }

      if (width <= 960) {
        for (const ctrl of snapshot.visibleRightControls) {
          assert.ok(
            ctrl.height >= 27 && ctrl.height <= 29,
            `Expected 28px control height at ${width}px for ${ctrl.testId}, got ${ctrl.height}px`,
          );
          if (ctrl.isIconSquareCandidate) {
            assert.ok(
              Math.abs(ctrl.width - ctrl.height) <= 1,
              `Expected square icon button at ${width}px for ${ctrl.testId}, got ${ctrl.width}x${ctrl.height}`,
            );
          }
        }
      }

      if (width === 1321) {
        assert.equal(snapshot.labelMdVisible, true, 'Expected .otv-hide-label-md visible at 1321px');
        assert.equal(snapshot.moreBtnVisible, true, 'Expected more button visible at 1321px');
      } else if (width === 1320) {
        assert.equal(snapshot.labelMdVisible, false, 'Expected .otv-hide-label-md hidden at 1320px');
        assert.equal(snapshot.moreBtnVisible, true, 'Expected more button visible at 1320px');
      } else if (width <= 1220) {
        assert.equal(snapshot.moreBtnVisible, true, `Expected more button visible at ${width}px`);
      }
    }

    // Verify 740px overflow menu & anchored popovers (dark theme).
    await page.setViewport({ width: 740, height: 860, deviceScaleFactor: 1 });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await page.click('[data-testid="canvas-subbar-more-btn"]');
    await page.waitForSelector('[data-testid="canvas-subbar-more-menu"]', { visible: true, timeout: 5_000 });

    const menu740 = await page.evaluate(() => ({
      hasModels: Boolean(document.querySelector('[data-testid="more-menu-models"]')),
      hasSaveTemplate: Boolean(document.querySelector('[data-testid="more-menu-save-template"]')),
      hasShare: Boolean(document.querySelector('[data-testid="more-menu-share"]')),
      hasUndo: Boolean(document.querySelector('[data-testid="more-menu-undo"]')),
    }));
    assert.deepEqual(menu740, {
      hasModels: true,
      hasSaveTemplate: true,
      hasShare: false,
      hasUndo: false,
    });

    await page.click('[data-testid="more-menu-save-template"]');
    await page.waitForSelector('.otv-popover input[placeholder="模板名称"]', { visible: true, timeout: 5_000 });
    const tplBox = await page.$eval('.otv-popover', (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    });
    assert.ok(
      tplBox.left >= 4 && tplBox.right <= 736 && tplBox.top >= 30,
      `Save template popover out of bounds at 740px: ${JSON.stringify(tplBox)}`,
    );
    await page.keyboard.press('Escape');

    // Verify 520px overflow menu in light theme.
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'light');
    });
    await page.setViewport({ width: 520, height: 860, deviceScaleFactor: 1 });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await page.click('[data-testid="canvas-subbar-more-btn"]');
    await page.waitForSelector('[data-testid="canvas-subbar-more-menu"]', { visible: true, timeout: 5_000 });
    const menu520 = await page.evaluate(() => {
      const menu = document.querySelector<HTMLElement>('[data-testid="canvas-subbar-more-menu"]');
      const r = menu?.getBoundingClientRect();
      return {
        hasUndo: Boolean(document.querySelector('[data-testid="more-menu-undo"]')),
        hasRedo: Boolean(document.querySelector('[data-testid="more-menu-redo"]')),
        hasModels: Boolean(document.querySelector('[data-testid="more-menu-models"]')),
        hasSaveTemplate: Boolean(document.querySelector('[data-testid="more-menu-save-template"]')),
        shareText: document.querySelector('[data-testid="more-menu-share"]')?.textContent?.trim(),
        rect: r ? { left: r.left, right: r.right } : null,
      };
    });
    assert.equal(menu520.hasUndo, true);
    assert.equal(menu520.hasRedo, true);
    assert.equal(menu520.hasModels, true);
    assert.equal(menu520.hasSaveTemplate, true);
    assert.equal(menu520.shareText, '导出与分享');
    assert.ok(
      menu520.rect && menu520.rect.left >= 4 && menu520.rect.right <= 516,
      `More menu clipped at 520px: ${JSON.stringify(menu520.rect)}`,
    );
    await page.keyboard.press('Escape');

    // Verify 375px ultra-narrow overflow menu includes idle Jobs.
    await page.setViewport({ width: 375, height: 860, deviceScaleFactor: 1 });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await page.click('[data-testid="canvas-subbar-more-btn"]');
    await page.waitForSelector('[data-testid="canvas-subbar-more-menu"]', { visible: true, timeout: 5_000 });
    const menu375 = await page.evaluate(() => {
      const menu = document.querySelector<HTMLElement>('[data-testid="canvas-subbar-more-menu"]');
      const r = menu?.getBoundingClientRect();
      return {
        hasJobs: Boolean(document.querySelector('[data-testid="more-menu-jobs"]')),
        rect: r ? { left: r.left, right: r.right } : null,
      };
    });
    assert.equal(menu375.hasJobs, true, 'Expected idle Jobs item in More menu at 375px');
    assert.ok(
      menu375.rect && menu375.rect.left >= 4 && menu375.rect.right <= 371,
      `More menu clipped at 375px: ${JSON.stringify(menu375.rect)}`,
    );

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
  });
});
