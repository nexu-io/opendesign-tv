import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from '../server/index.ts';
import { computeDockPopoverLayout } from '../web/src/components/canvas/dockPopoverPosition.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_DIST_DIR = path.join(REPO_ROOT, 'web', 'dist');

function resolveChromePath(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter((p): p is string => Boolean(p));
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

describe('NodeParamDock popover positioning & dismissal regressions (OPEND-7065, OPEND-7061)', () => {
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

  it('computes unclipped viewport placement with auto-flip and horizontal clamping', () => {
    // 1. Ample space above -> opens upward above trigger
    const upward = computeDockPopoverLayout({
      triggerRect: { top: 520, bottom: 548, left: 300, right: 420, width: 120, height: 28 },
      popoverSize: { width: 320, height: 260 },
      viewport: { width: 1440, height: 900 },
      align: 'end',
    });
    assert.equal(upward.placement, 'top');
    assert.equal(upward.left, 100);
    assert.equal(upward.bottom, 900 - (520 - 8));
    assert.equal(upward.top, undefined);
    assert.ok(upward.maxHeight >= 260);

    // 2. Trigger near top edge -> flips downward so nothing clips above viewport
    const flipped = computeDockPopoverLayout({
      triggerRect: { top: 148, bottom: 174, left: 480, right: 560, width: 80, height: 26 },
      popoverSize: { width: 320, height: 278 },
      viewport: { width: 1440, height: 900 },
      align: 'end',
    });
    assert.equal(flipped.placement, 'bottom');
    assert.equal(flipped.top, 182);
    assert.equal(flipped.bottom, undefined);
    assert.ok(flipped.top + flipped.maxHeight <= 900 - 12);

    // 3. Narrow viewport right-aligned trigger near left edge -> clamps left >= margin
    const clampLeft = computeDockPopoverLayout({
      triggerRect: { top: 480, bottom: 508, left: 30, right: 140, width: 110, height: 28 },
      popoverSize: { width: 280, height: 220 },
      viewport: { width: 480, height: 640 },
      align: 'end',
    });
    assert.equal(clampLeft.left, 12);
    assert.ok(clampLeft.left + 280 <= 480 - 12);

    // 4. Narrow viewport left-aligned trigger near right edge -> clamps right <= viewport - margin
    const clampRight = computeDockPopoverLayout({
      triggerRect: { top: 480, bottom: 508, left: 320, right: 420, width: 100, height: 28 },
      popoverSize: { width: 332, height: 280 },
      viewport: { width: 480, height: 640 },
      align: 'start',
    });
    assert.equal(clampRight.left, 480 - 12 - 332);
    assert.ok(clampRight.left >= 12);

    // 5. Ultra-narrow viewport shrinks maxWidth to fit inside margins
    const ultraNarrow = computeDockPopoverLayout({
      triggerRect: { top: 360, bottom: 388, left: 40, right: 160, width: 120, height: 28 },
      popoverSize: { width: 332, height: 280 },
      viewport: { width: 320, height: 500 },
      align: 'start',
    });
    assert.equal(ultraNarrow.maxWidth, 320 - 24);
    assert.equal(ultraNarrow.left, 12);

    // 6. Sticky bottom placement avoids vertical jumping while filtering list shrinks height
    const stickyBottom = computeDockPopoverLayout({
      triggerRect: { top: 200, bottom: 228, left: 120, right: 240, width: 120, height: 28 },
      popoverSize: { width: 332, height: 110 },
      viewport: { width: 1440, height: 900 },
      align: 'start',
      preferredPlacement: 'bottom',
    });
    assert.equal(stickyBottom.placement, 'bottom');
    assert.equal(stickyBottom.top, 236);
  });

  it('verifies OPEND-7065 unclipped popovers/empty states and OPEND-7061 generate/outside dismissal in headless Chrome', async (t) => {
    const indexPath = path.join(WEB_DIST_DIR, 'index.html');
    const chromePath = resolveChromePath();
    if (!existsSync(indexPath) || !chromePath) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }

    const tmpRoot = await makeTempDir('opentv-dock-popovers-');
    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: path.join(tmpRoot, 'projects'),
      configPath: path.join(tmpRoot, 'config.json'),
      templatesPath: path.join(tmpRoot, 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      enableWatcher: false,
    });

    // Exercise the configured Generate path. The run request is intercepted below.
    t.mock.method(handle.providers, 'listProviders', async () => [
      { id: 'atlascloud', kind: 'atlascloud', name: 'AtlasCloud', enabled: true, hasApiKey: true },
    ]);

    const { project, canvas } = await handle.store.createProject({ name: 'Dock Popover Regression' });
    await handle.store.updateCanvas(project.id, canvas.id, {
      nodes: [
        {
          id: 'node-video-1',
          type: 'video',
          position: { x: 100, y: 20 },
          data: {
            label: 'Video Shot 1',
            nodeType: 'video',
            status: 'idle',
            model: 'minimax/h3-developer/text-to-video',
            mode: 'text-to-video',
            prompt: 'rainy neon street',
            aspectRatio: '9:16',
            resolution: '720p',
            durationSec: 5,
          },
        },
        {
          id: 'node-image-1',
          type: 'image',
          position: { x: 480, y: 200 },
          data: {
            label: 'Image Keyframe 1',
            nodeType: 'image',
            status: 'idle',
            model: 'google/nano-banana-3/text-to-image',
            mode: 'text-to-image',
            prompt: 'neon detective in rain',
            aspectRatio: '9:16',
            resolution: '720p',
          },
        },
      ],
      edges: [],
    });

    // Also create a single-node canvas to assert empty-state hints cleanly
    const singleCanvas = await handle.store.createCanvas(project.id, { name: 'Single Node Canvas' });
    await handle.store.updateCanvas(project.id, singleCanvas.id, {
      nodes: [
        {
          id: 'node-solo-video',
          type: 'video',
          position: { x: 140, y: 120 },
          data: {
            label: 'Solo Video',
            nodeType: 'video',
            status: 'idle',
            model: 'minimax/h3-developer/text-to-video',
            mode: 'text-to-video',
            prompt: '',
            aspectRatio: '9:16',
            resolution: '720p',
            durationSec: 5,
          },
        },
      ],
      edges: [],
    });

    const { url } = await handle.listen(0, '127.0.0.1');
    const browser = await puppeteer.launch({
      executablePath: chromePath,
      headless: true,
      args: ['--no-sandbox', '--accept-lang=zh-CN,zh', '--disable-setuid-sandbox', '--disable-gpu'],
    });

    const pageErrors: string[] = [];
    let runRequestCount = 0;
    const runControl: { release: (() => void) | null } = { release: null };

    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      page.on('pageerror', (err) => {
        pageErrors.push(err instanceof Error ? err.message : String(err));
      });

      await page.setRequestInterception(true);
      page.on('request', (req) => {
        if (req.url().includes('/run') && req.method() === 'POST') {
          runRequestCount += 1;
          runControl.release = () => {
            void req
              .respond({
                status: 500,
                contentType: 'application/json',
                body: JSON.stringify({ error: 'simulated run response' }),
              })
              .catch(() => undefined);
          };
          return;
        }
        void req.continue();
      });

      await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('[data-id="node-video-1"]');
      await new Promise((r) => setTimeout(r, 350));

      const waitPopoverOpen = (kind?: string) =>
        page.waitForFunction(
          (expectedKind) => {
            const pop = document.querySelector<HTMLElement>('.otv-dock-popover');
            if (!pop) return false;
            if (window.getComputedStyle(pop).visibility === 'hidden') return false;
            return expectedKind ? pop.dataset.popoverKind === expectedKind : true;
          },
          { timeout: 5_000 },
          kind ?? null,
        );

      const waitPopoverClosed = () =>
        page.waitForFunction(() => !document.querySelector('.otv-dock-popover'), {
          timeout: 5_000,
        });

      const inspectActivePopover = () =>
        page.evaluate(() => {
          const pop = document.querySelector<HTMLElement>('.otv-dock-popover');
          if (!pop) return null;
          const rect = pop.getBoundingClientRect();
          const style = window.getComputedStyle(pop);
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const points: Array<[number, number]> = [
            [rect.left + rect.width / 2, rect.top + 8],
            [rect.left + rect.width / 2, rect.top + rect.height / 2],
            [rect.left + rect.width / 2, rect.bottom - 8],
          ];
          const hits = points.map(([x, y]) => {
            const el = document.elementFromPoint(x, y);
            return Boolean(el && (el === pop || pop.contains(el)));
          });
          const tabs = Array.from(pop.querySelectorAll<HTMLButtonElement>('[data-testid^="dock-preset-tab-"]'));
          const tabVisibility = tabs.map((btn) => {
            const br = btn.getBoundingClientRect();
            const el = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
            return {
              id: btn.dataset.testid,
              inPop: br.left >= rect.left - 1 && br.right <= rect.right + 1 && br.top >= rect.top - 1 && br.bottom <= rect.bottom + 1,
              hittable: Boolean(el && (el === btn || btn.contains(el))),
            };
          });
          return {
            kind: pop.dataset.popoverKind ?? null,
            placement: pop.dataset.popoverPlacement ?? null,
            zIndex: style.zIndex,
            inBodyPortal: pop.parentElement === document.body,
            inViewport:
              rect.left >= 0 &&
              rect.top >= 0 &&
              rect.right <= vw + 0.5 &&
              rect.bottom <= vh + 0.5,
            hits,
            tabVisibility,
          };
        });

      const clickTrigger = async (testId: string, expectedKind?: string) => {
        const sel = `[data-testid="${testId}"]`;
        await page.waitForSelector(sel);
        const box = await page.$eval(sel, (el) => {
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        await page.mouse.click(box.x, box.y);
        if (expectedKind) {
          await waitPopoverOpen(expectedKind);
        } else {
          await new Promise((r) => setTimeout(r, 80));
        }
      };

      const findUncoveredDockPoint = () =>
        page.evaluate(() => {
          const dock = document.querySelector('.otv-param-dock')?.getBoundingClientRect();
          const pop = document.querySelector('.otv-dock-popover')?.getBoundingClientRect();
          if (!dock) return null;
          const candidates: Array<[number, number]> = [
            [dock.right - 8, dock.bottom - 10],
            [dock.left + 8, dock.bottom - 10],
            [dock.left + dock.width / 2, dock.top + 14],
            [dock.right - 12, dock.top + 14],
          ];
          for (const [x, y] of candidates) {
            const insidePop =
              pop && x >= pop.left - 2 && x <= pop.right + 2 && y >= pop.top - 2 && y <= pop.bottom + 2;
            if (!insidePop) return { x, y };
          }
          return { x: dock.right - 6, y: dock.bottom - 6 };
        });

      // ---- OPEND-7065: Video node popovers + Escape + preset selection ----
      await page.click('[data-id="node-video-1"]');
      await page.waitForSelector('.otv-param-dock');

      const allTriggers: Array<[string, string]> = [
        ['dock-add-ref-btn', 'add-ref'],
        ['dock-presets-btn', 'presets'],
        ['dock-at-ref-btn', 'at-ref'],
        ['dock-more-btn', 'more'],
        ['dock-models-btn', 'models'],
        ['dock-modes-btn', 'modes'],
        ['dock-params-btn', 'params'],
      ];

      for (const [triggerId, kind] of allTriggers) {
        await clickTrigger(triggerId, kind);
        const info = await inspectActivePopover();
        assert.ok(info, `Popover should open for ${triggerId}`);
        assert.equal(info.inBodyPortal, true, `${triggerId} popover must portal to document.body`);
        assert.equal(info.zIndex, '90', `${triggerId} popover must render above floating agent panel (z-index: 90)`);
        assert.equal(info.inViewport, true, `${triggerId} popover must stay inside viewport`);
        assert.deepEqual(info.hits, [true, true, true], `${triggerId} popover must be 100% hittable`);

        if (triggerId === 'dock-presets-btn') {
          assert.equal(info.tabVisibility.length, 7, 'All 7 preset tabs (including quick prompts) must exist');
          for (const tab of info.tabVisibility) {
            assert.equal(tab.inPop, true, `Preset tab ${tab.id} must not overflow popover`);
            assert.equal(tab.hittable, true, `Preset tab ${tab.id} must be clickable`);
          }
        }

        // Pressing Escape must close ONLY the popover and keep NodeParamDock mounted
        await page.keyboard.press('Escape');
        await waitPopoverClosed();
        const dockStillOpen = await page.evaluate(() => Boolean(document.querySelector('.otv-param-dock')));
        assert.equal(dockStillOpen, true, `Escape from ${triggerId} popover must NOT deselect node or unmount dock`);
      }

      // Select a style preset -> fills prompt, sets active preset count, closes popover, shows checkmark when reopened
      await clickTrigger('dock-presets-btn', 'presets');
      await page.click('[data-testid="dock-presets-popover"] .otv-mention-item');
      await waitPopoverClosed();
      const afterStyle = await page.evaluate(() => ({
        prompt: document.querySelector<HTMLElement>('.otv-dock-prompt-input')?.dataset.promptValue ?? '',
        badge: document.querySelector('.otv-dock-count-dot')?.textContent?.trim() ?? '',
      }));
      assert.ok(afterStyle.prompt.includes('rainy neon street') && afterStyle.prompt.length > 25);
      assert.equal(afterStyle.badge, '1');

      // Reopen presets -> selected style has .active, and clicking quick prompt tab updates prompt
      await clickTrigger('dock-presets-btn', 'presets');
      const hasActiveStyle = await page.evaluate(() =>
        Boolean(document.querySelector('[data-testid="dock-presets-popover"] .otv-mention-item.active')),
      );
      assert.equal(hasActiveStyle, true, 'Previously chosen style preset should show active state');
      await page.click('[data-testid="dock-preset-tab-quick"]');
      await page.waitForSelector('[data-testid="dock-preset-tab-quick"].active');
      await page.click('[data-testid="dock-presets-popover"] .otv-mention-item');
      await waitPopoverClosed();

      // ---- OPEND-7065: Near-top dock, narrow viewport (900x600), and canvas zoom ----
      await page.evaluate(() => {
        const dock = document.querySelector<HTMLElement>('.otv-param-dock-wrap');
        if (dock) dock.style.top = '12px';
      });
      for (const [triggerId, kind] of [
        ['dock-presets-btn', 'presets'],
        ['dock-models-btn', 'models'],
        ['dock-params-btn', 'params'],
        ['dock-add-ref-btn', 'add-ref'],
      ] as const) {
        await clickTrigger(triggerId, kind);
        const info = await inspectActivePopover();
        assert.ok(info, `${triggerId} near top must open`);
        assert.equal(info.inViewport, true, `${triggerId} near top must stay within viewport`);
        assert.deepEqual(info.hits, [true, true, true], `${triggerId} near top must remain 100% hittable`);
        await page.keyboard.press('Escape');
        await waitPopoverClosed();
      }

      // Reset inline top and verify narrow viewport (900x600) where old stage overflow sliced presets tabs
      await page.evaluate(() => {
        const dock = document.querySelector<HTMLElement>('.otv-param-dock-wrap');
        if (dock) dock.style.top = '';
      });
      for (const [width, height] of [[960, 620], [900, 600]]) {
        await page.setViewport({ width, height });
        await page.waitForFunction(() => {
          const sidebar = document.querySelector('.otv-agent-sidebar');
          const run = document.querySelector('[data-testid="dock-run-btn"]');
          const workflow = document.querySelector('.otv-bar-run-label')?.closest('button');
          if (!sidebar || !run || !workflow) return false;
          return [run, workflow].every((button) => {
            const rect = button.getBoundingClientRect();
            return rect.width > 0 && [0.1, 0.5, 0.9].every((x) =>
              button.contains(document.elementFromPoint(rect.left + rect.width * x, rect.top + rect.height / 2)),
            );
          });
        }, { timeout: 5_000 });
      }
      for (const [triggerId, kind] of [
        ['dock-presets-btn', 'presets'],
        ['dock-models-btn', 'models'],
        ['dock-modes-btn', 'modes'],
        ['dock-params-btn', 'params'],
      ] as const) {
        await clickTrigger(triggerId, kind);
        const info = await inspectActivePopover();
        assert.ok(info, `${triggerId} in 900x600 must open`);
        assert.equal(info.inViewport, true, `${triggerId} in 900x600 must stay in viewport`);
        assert.deepEqual(info.hits, [true, true, true], `${triggerId} in 900x600 must be 100% hittable`);
        if (triggerId === 'dock-presets-btn') {
          for (const tab of info.tabVisibility) {
            assert.equal(tab.hittable, true, `Preset tab ${tab.id} must remain hittable in 900x600`);
          }
        }
        await page.keyboard.press('Escape');
        await waitPopoverClosed();
      }

      // Restore desktop viewport and test zoom changes while keeping popovers unclipped
      await page.setViewport({ width: 1440, height: 900 });
      await new Promise((r) => setTimeout(r, 300));
      await page.keyboard.down('Control');
      await page.keyboard.press('=');
      await page.keyboard.press('=');
      await page.keyboard.up('Control');
      await new Promise((r) => setTimeout(r, 250));
      await clickTrigger('dock-presets-btn', 'presets');
      const zoomedInfo = await inspectActivePopover();
      assert.ok(zoomedInfo && zoomedInfo.inViewport && zoomedInfo.hits.every(Boolean));
      await page.keyboard.press('Escape');
      await waitPopoverClosed();

      // ---- OPEND-7061: Image node Generate + outside clicks + menu switch + running state ----
      await page.keyboard.down('Control');
      await page.keyboard.press('0');
      await page.keyboard.up('Control');
      await new Promise((r) => setTimeout(r, 300));
      await page.click('[data-id="node-image-1"]');
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLElement>('.otv-dock-prompt-input')?.dataset.promptValue ===
          'neon detective in rain',
        { timeout: 5_000 },
      );

      // 1. Model search works, empty search shows explicit empty state, and double-clicking inside popover never spawns canvas node menu
      const initialPrompt = await page.$eval(
        '.otv-dock-prompt-input',
        (el) => (el as HTMLElement).dataset.promptValue ?? '',
      );
      assert.equal(initialPrompt, 'neon detective in rain');
      await clickTrigger('dock-models-btn', 'models');
      await page.type('[data-testid="dock-models-popover"] .otv-search-wrap input', 'ZZZZ_NO_MATCH');
      await page.waitForSelector('[data-testid="dock-models-popover"] .otv-dock-popover-empty');
      const emptySearchMsg = await page.$eval(
        '[data-testid="dock-models-popover"] .otv-dock-popover-empty',
        (el) => el.textContent?.trim() ?? '',
      );
      assert.ok(emptySearchMsg.length > 0, 'Empty model search must show explicit hint');

      const searchInputBox = await page.$eval('[data-testid="dock-models-popover"] .otv-search-wrap input', (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await page.mouse.click(searchInputBox.x, searchInputBox.y, { count: 2 });
      const spawnPickerCount = await page.$$eval('.otv-flow-wrap > .otv-popover', (els) => els.length);
      assert.equal(spawnPickerCount, 0, 'Double-clicking inside portaled popover must not trigger canvas spawnPicker');

      // 2. Direct menu switching: from models -> single click modes -> single click params
      await clickTrigger('dock-modes-btn', 'modes');
      assert.equal(await page.$$eval('.otv-dock-popover', (els) => els.length), 1);
      await clickTrigger('dock-params-btn', 'params');
      assert.equal(await page.$$eval('.otv-dock-popover', (els) => els.length), 1);

      // Toggle param (16:9) inside params popover — popover stays open during param adjustments
      await page.evaluate(() => {
        const btn = Array.from(document.querySelectorAll('[data-testid="dock-params-popover"] button')).find((b) =>
          (b.textContent ?? '').includes('16:9'),
        ) as HTMLButtonElement | undefined;
        btn?.click();
      });
      await page.waitForFunction(
        () => document.querySelector('[data-testid="dock-params-btn"]')?.textContent?.includes('16:9') ?? false,
        { timeout: 5_000 },
      );
      assert.equal((await inspectActivePopover())?.kind, 'params', 'Adjusting params keeps popover open');

      // 3. Click prompt textarea while popover is open -> closes popover AND focuses textarea on first click
      await clickTrigger('dock-presets-btn', 'presets');
      const taCenter = await page.$eval('.otv-dock-prompt-input', (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await page.mouse.click(taCenter.x, taCenter.y);
      await waitPopoverClosed();
      assert.equal(
        await page.evaluate(() => document.activeElement?.classList.contains('otv-dock-prompt-input')),
        true,
        'Prompt textarea must receive focus on first click',
      );

      // 4. Click uncovered dock whitespace, selected node card, and disabled button in another anchor -> all close popover
      await clickTrigger('dock-modes-btn', 'modes');
      const uncoveredOutsideModes = await findUncoveredDockPoint();
      assert.ok(uncoveredOutsideModes, 'Should locate uncovered outside point on dock');
      await page.mouse.click(uncoveredOutsideModes.x, uncoveredOutsideModes.y);
      await waitPopoverClosed();

      await clickTrigger('dock-modes-btn', 'modes');
      const nodeCardMid = await page.$eval('[data-id="node-image-1"]', (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await page.mouse.click(nodeCardMid.x, nodeCardMid.y);
      await waitPopoverClosed();

      await clickTrigger('dock-modes-btn', 'modes');
      await page.evaluate(() => {
        document.querySelector('[data-testid="dock-params-btn"]')?.setAttribute('disabled', 'true');
      });
      const paramsMid = await page.$eval('[data-testid="dock-params-btn"]', (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await page.mouse.click(paramsMid.x, paramsMid.y);
      await waitPopoverClosed();
      await page.evaluate(() => {
        document.querySelector('[data-testid="dock-params-btn"]')?.removeAttribute('disabled');
      });

      // 5. Open models popover -> click Generate directly -> closes immediately, submits EXACTLY ONCE, preserves prompt & 16:9
      await clickTrigger('dock-models-btn', 'models');
      const runBtnBox = await page.$eval('[data-testid="dock-run-btn"]', (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await page.mouse.click(runBtnBox.x, runBtnBox.y);
      await waitPopoverClosed();
      await page.waitForFunction(
        () => Boolean(document.querySelector('[data-id="node-image-1"] .otv-node.running')),
        { timeout: 5_000 },
      );
      assert.equal(runRequestCount, 1, 'Clicking Generate with open popover must submit exactly once');
      const runningState = await page.evaluate(() => ({
        running: Boolean(document.querySelector('[data-id="node-image-1"] .otv-node.running')),
        prompt: document.querySelector<HTMLElement>('.otv-dock-prompt-input')?.dataset.promptValue ?? '',
        paramsLabel: document.querySelector('[data-testid="dock-params-btn"]')?.textContent ?? '',
      }));
      assert.equal(runningState.running, true, 'Node must enter running state immediately');
      assert.equal(runningState.prompt, initialPrompt, 'Closing popover must not clear prompt');
      assert.ok(runningState.paramsLabel.includes('16:9'), 'Closing popover must preserve chosen aspect ratio');

      // 6. While generating: open modes popover -> clicking disabled Generate button OR outside closes popover cleanly
      await clickTrigger('dock-modes-btn', 'modes');
      await page.mouse.click(runBtnBox.x, runBtnBox.y);
      await waitPopoverClosed();
      assert.equal(runRequestCount, 1, 'Clicking disabled Generate button must not submit a duplicate run');

      await clickTrigger('dock-params-btn', 'params');
      const uncoveredDockPoint = await findUncoveredDockPoint();
      assert.ok(uncoveredDockPoint, 'Should locate uncovered outside point on dock');
      await page.mouse.click(uncoveredDockPoint.x, uncoveredDockPoint.y);
      await waitPopoverClosed();

      runControl.release?.();
      await page.waitForFunction(
        () => !document.querySelector('[data-id="node-image-1"] .otv-node.running'),
        { timeout: 5_000 },
      );

      // 7. Clicking canvas blank area closes popover immediately
      await clickTrigger('dock-models-btn', 'models');
      const stageCorner = await page.$eval('.otv-canvas-stage', (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + 24, y: r.bottom - 90 };
      });
      await page.mouse.click(stageCorner.x, stageCorner.y);
      await waitPopoverClosed();

      // ---- Single-node canvas empty-state checks for add-ref and at-ref ----
      await page.goto(`${url}/projects/${project.id}/canvas/${singleCanvas.id}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('[data-id="node-solo-video"]');
      await new Promise((r) => setTimeout(r, 300));
      await page.click('[data-id="node-solo-video"]');
      await page.waitForSelector('.otv-param-dock');

      await clickTrigger('dock-add-ref-btn', 'add-ref');
      const addRefEmpty = await page.$eval(
        '[data-testid="dock-add-ref-popover"] .otv-dock-popover-empty',
        (el) => el.textContent?.trim() ?? '',
      );
      assert.ok(addRefEmpty.length > 0, 'add-ref must show clear empty hint when canvas has no other nodes');
      await page.keyboard.press('Escape');
      await waitPopoverClosed();

      await clickTrigger('dock-at-ref-btn', 'at-ref');
      const atRefEmpty = await page.$eval(
        '[data-testid="dock-at-ref-popover"] .otv-dock-popover-empty',
        (el) => el.textContent?.trim() ?? '',
      );
      assert.ok(atRefEmpty.length > 0, 'at-ref must show clear empty hint when no nodes or assets exist');
      await page.keyboard.press('Escape');
      await waitPopoverClosed();

      assert.deepEqual(pageErrors, [], `Expected zero page errors, got: ${pageErrors.join('; ')}`);
    } finally {
      await browser.close();
      await handle.close();
    }
  });
});
