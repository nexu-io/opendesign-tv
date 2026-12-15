import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from '../server/index.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_DIST_DIR = path.join(REPO_ROOT, 'web', 'dist');

function resolveChromePath(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter((p): p is string => Boolean(p));
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

const MOCK_AGENTS = [
  { id: 'agy', label: 'Antigravity', bin: 'agy', installed: true, models: ['gemini-3.1-pro-preview'] },
  { id: 'claude', label: 'Claude Code', bin: 'claude', installed: true, models: ['claude-sonnet-4-6'] },
  { id: 'dsh', label: 'DeepSeek Harness', bin: 'dsh', installed: true, models: ['deepseek-r1'] },
  { id: 'hermes', label: 'OpenTV Built-in Director', bin: 'hermes', installed: true, models: ['director-pro'] },
].map((agent) => ({ ...agent, version: '1.0.0', description: agent.label, website: 'https://opendesign.tv' }));

interface Rect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

interface ToolbarSnapshot {
  composerBox: Rect;
  leftGroup: Rect;
  agentBtn: Rect;
  agentLabel: Rect & { scrollWidth: number; clientWidth: number };
  modeBtn: Rect;
  modeLabel: Rect & { scrollWidth: number; clientWidth: number };
  sendBtn: Rect;
}

describe('AgentPanel composer toolbar layout regressions (OPEND-7093)', () => {
  const tempDirs: string[] = [];

  after(async () => {
    await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined)));
  });

  it('keeps semantic composer toolbar overflow, ellipsis, and container-query wrap guards in source', async () => {
    const agentDir = path.join(REPO_ROOT, 'web', 'src', 'components', 'agent');
    const [tsx, picker, css, panel] = await Promise.all([
      readFile(path.join(agentDir, 'AgentPanel.tsx'), 'utf8'),
      readFile(path.join(agentDir, 'AgentModelPicker.tsx'), 'utf8'),
      readFile(path.join(REPO_ROOT, 'web', 'src', 'components', 'canvas', 'workspace-panels.css'), 'utf8'),
      readFile(path.join(agentDir, 'agent-panel.css'), 'utf8'),
    ]);

    for (const cls of ['otv-agent-composer-toolbar', 'otv-agent-composer-left',
      'otv-agent-composer-right', 'otv-composer-ctrl-select', 'otv-turn-action']) {
      assert.ok(tsx.includes(cls), `AgentPanel.tsx must reference .${cls}`);
    }
    assert.ok(picker.includes('otv-picker-trigger'));
    assert.match(css, /\.otv-agent-composer-box\s*\{[^}]*container-type:\s*inline-size;/s);
    assert.match(panel, /\.otv-agent-composer-left\s*\{[^}]*min-width:\s*0;/s);
    assert.doesNotMatch(panel, /\.otv-agent-composer-left\s*\{[^}]*overflow:\s*hidden;/s);
    assert.match(panel, /\.otv-picker-trigger\s*\{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;/s);
    assert.match(panel, /\.otv-composer-ctrl-select\s*\{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;/s);
    assert.match(css, /@container\s*\(max-width:\s*296px\)\s*\{[^}]*\.otv-agent-composer-toolbar\s*\{[^}]*flex-wrap:\s*wrap;/s);
  });

  it('prevents Agent/Mode overlap and keeps Send width stable across EN/ZH, sending, long labels, and narrow widths in headless Chrome', async (t) => {
    const chromePath = resolveChromePath();
    if (!existsSync(path.join(WEB_DIST_DIR, 'index.html')) || !chromePath) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }

    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'opentv-agent-composer-7093-'));
    tempDirs.push(tmpRoot);
    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: path.join(tmpRoot, 'projects'),
      configPath: path.join(tmpRoot, 'config.json'),
      templatesPath: path.join(tmpRoot, 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      enableWatcher: false,
      tracking: { spmA: null },
    });

    let browser: Awaited<ReturnType<typeof puppeteer.launch>> | null = null;


    try {
      const { project } = await handle.store.createProject({ name: 'Composer Overlap Regression' });
      const { url } = await handle.listen(0, '127.0.0.1');
      browser = await puppeteer.launch({
        executablePath: chromePath,
        headless: true,
        args: ['--no-sandbox', '--accept-lang=zh-CN,zh', '--disable-setuid-sandbox', '--disable-gpu'],
      });

      for (const locale of ['en-US', 'zh-CN'] as const) {
        const page = await browser.newPage();
        const pageErrors: string[] = [];
        page.on('pageerror', (err) => pageErrors.push(err instanceof Error ? err.message : String(err)));

        await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
        await page.setRequestInterception(true);
        let interceptedSends = 0;
        page.on('request', (req) => {
          const reqUrl = req.url();
          if (reqUrl.includes('/api/agents') && req.method() === 'GET') {
            void req
              .respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ agents: MOCK_AGENTS }) })
              .catch(() => undefined);
            return;
          }
          if (reqUrl.includes('/agent/sessions/') && reqUrl.endsWith('/turn') && req.method() === 'POST') {
            interceptedSends += 1;
            const sid = new URL(reqUrl).pathname.split('/').at(-2)!;
            void handle.agentRuntime.getSession(project.id, sid).then(session => req.respond({
              status: 200, contentType: 'application/json',
              body: JSON.stringify({ session: { ...session, state: 'running' }, queued: false }),
            }));
            return;
          }
          void req.continue().catch(() => undefined);
        });

        await page.evaluateOnNewDocument((loc: string) => localStorage.setItem('opentv.locale', loc), locale);
        await page.goto(`${url}/projects/${project.id}/canvas`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('.otv-agent-composer-toolbar', { timeout: 15_000 });
        await page.evaluate(() => document.fonts.ready);

        const selectAgent = async (label: string) => {
          const agent = MOCK_AGENTS.find(a => a.label === label)!;
          await page.click('.otv-picker-trigger');
          const option = `[data-agent="${agent.id}"]`;
          await page.waitForSelector(option, { visible: true });
          await page.click(option);
          const model = `[data-model="${agent.models[0]}"]`;
          await page.waitForSelector(model, { visible: true });
          await page.click(model);
          await page.waitForSelector(`.otv-picker-trigger[data-value="${agent.models[0]}"]`);
          assert.equal(await page.$eval('.otv-picker-agent-name', el => el.textContent), label);
        };

        const selectMode = async (mode: string) => {
          await page.select('.otv-composer-ctrl-select', mode);
          await page.waitForFunction(expected =>
            document.querySelector<HTMLSelectElement>('.otv-composer-ctrl-select')?.value === expected, {}, mode);
        };

        const measure = (): Promise<ToolbarSnapshot> =>
          page.evaluate(() => {
            const box = (el: Element): Rect => {
              const r = el.getBoundingClientRect();
              return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
            };
            const composerBox = document.querySelector('aside[aria-label="OpenTV Agent"] .otv-agent-composer-box')!;
            const toolbar = composerBox.querySelector('.otv-agent-composer-toolbar')!;
            const agentBtn = toolbar.querySelector('.otv-picker-trigger')!;
            const agentLabel = agentBtn.querySelector('.otv-picker-agent-name') as HTMLElement;
            const modeBtn = toolbar.querySelector('.otv-composer-ctrl-select')!;
            const modeLabel = modeBtn as HTMLElement;
            return {
              composerBox: box(composerBox),
              leftGroup: box(toolbar.querySelector('.otv-agent-composer-left')!),
              agentBtn: box(agentBtn),
              agentLabel: { ...box(agentLabel), scrollWidth: agentLabel.scrollWidth, clientWidth: agentLabel.clientWidth },
              modeBtn: box(modeBtn),
              modeLabel: { ...box(modeLabel), scrollWidth: modeLabel.scrollWidth, clientWidth: modeLabel.clientWidth },
              sendBtn: box(toolbar.querySelector('.otv-turn-action')!),
            };
          });

        const assertClean = (snap: ToolbarSnapshot, ctx: string, expectFullAgent = false) => {
          const sameRow = Math.abs(snap.agentBtn.top - snap.modeBtn.top) < 6;
          if (sameRow) {
            assert.ok(snap.modeBtn.left - snap.agentBtn.right >= 5.5, `${ctx}: Agent/Mode box overlap`);
            assert.ok(snap.modeLabel.left - snap.agentLabel.right >= 16, `${ctx}: Agent/Mode text too close`);
          } else {
            assert.ok(snap.modeBtn.top - snap.agentBtn.bottom >= 5.5, `${ctx}: Wrapped rows too close`);
          }
          assert.ok(snap.sendBtn.left - snap.modeBtn.right >= 3.5, `${ctx}: Mode/Send overlap`);
          assert.ok(snap.agentBtn.width >= 32 && snap.agentLabel.width >= 16, `${ctx}: Agent button collapsed`);
          assert.ok(snap.agentBtn.right <= snap.leftGroup.right + 0.5, `${ctx}: Agent overflowed left group`);
          assert.ok(
            snap.sendBtn.right <= snap.composerBox.right + 0.5 && snap.modeBtn.left >= snap.composerBox.left - 0.5,
            `${ctx}: Right controls overflowed composer box`,
          );
          if (expectFullAgent) {
            assert.ok(snap.agentLabel.scrollWidth <= snap.agentLabel.clientWidth + 1, `${ctx}: Agent truncated`);
          }
        };

        // 1. Default desktop (1440px): Antigravity + Auto idle -> sending (0px Send width jitter)
        await selectAgent('Antigravity');
        await selectMode('auto');
        const idleSnap = await measure();
        assertClean(idleSnap, `[${locale}] 1440px Antigravity + Auto idle`, true);

        const sendsBefore = interceptedSends;
        await page.type('aside[aria-label="OpenTV Agent"] textarea', 'Create a 3-shot storyboard');
        await page.click('.otv-turn-action');
        await page.waitForFunction(
          () => Boolean(document.querySelector('.otv-turn-action svg.lucide-square')),
          { timeout: 5_000 },
        );
        // Wait for createSession to settle and POST /turn to be intercepted before switching controls
        const waitStart = Date.now();
        while (interceptedSends <= sendsBefore && Date.now() - waitStart < 5_000) {
          await new Promise((r) => setTimeout(r, 30));
        }
        assert.ok(interceptedSends > sendsBefore, `[${locale}] Expected POST /turn to be intercepted`);

        const sendingSnap = await measure();
        assertClean(sendingSnap, `[${locale}] 1440px Antigravity + Auto sending`, true);
        assert.ok(
          Math.abs(sendingSnap.sendBtn.width - idleSnap.sendBtn.width) <= 0.5,
          `[${locale}] Send width shifted on loading: ${idleSnap.sendBtn.width.toFixed(2)} -> ${sendingSnap.sendBtn.width.toFixed(2)}`,
        );

        await selectMode('canvas-only');
        assertClean(await measure(), `[${locale}] 1440px Antigravity + Canvas Only sending`, true);

        for (const agentLabel of ['Claude Code', 'DeepSeek Harness', 'OpenTV Built-in Director']) {
          await selectAgent(agentLabel);
          for (const mode of ['auto', 'plan', 'canvas-only'] as const) {
            await selectMode(mode);
            assertClean(await measure(), `[${locale}] 1440px ${agentLabel} + ${mode} sending`);
          }
        }

        // 2. Narrow desktop sidebar (1180px -> 316px sidebar)
        await page.setViewport({ width: 1180, height: 800, deviceScaleFactor: 2 });
        await page.waitForFunction(
          () => (document.querySelector('aside[aria-label="OpenTV Agent"]')?.getBoundingClientRect().width ?? 999) <= 316,
          { timeout: 5_000 },
        );
        for (const agentLabel of ['Antigravity', 'DeepSeek Harness', 'OpenTV Built-in Director']) {
          await selectAgent(agentLabel);
          for (const mode of ['auto', 'canvas-only'] as const) {
            await selectMode(mode);
            assertClean(await measure(), `[${locale}] 1180px narrow ${agentLabel} + ${mode} sending`, true);
          }
        }

        assert.deepEqual(pageErrors, [], `[${locale}] Expected zero page errors`);
        await page.close();
      }
    } finally {

      await browser?.close().catch(() => undefined);
      await handle.close().catch(() => undefined);
    }
  });
});
