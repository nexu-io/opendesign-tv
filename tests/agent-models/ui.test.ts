import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import puppeteer from 'puppeteer-core';
import { preview } from 'vite';
import type { AgentStatus } from '../../server/agent-models/types.ts';

const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dist = path.resolve(import.meta.dirname, '../../web/dist');

test('Local Agents previews the selected model, requires confirmation and restores safely', async (t) => {
  if (!existsSync(chrome) || !existsSync(path.join(dist, 'index.html'))) {
    return t.skip('Requires npm run build and a local CHROME_PATH');
  }

  // Serve only the built SPA. Intercept every API call before it reaches the network.
  const server = await preview({
    configFile: false,
    build: { outDir: dist },
    preview: { host: '127.0.0.1', port: 0 },
  });
  t.after(() => server.close());
  const origin = new URL(server.resolvedUrls!.local[0]).origin;
  const browser = await puppeteer.launch({
    executablePath: chrome,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 820 });
  page.setDefaultTimeout(5000);

  const base = { installed: true, notes: [], restartHint: '' };
  const agents: AgentStatus[] = [
    { ...base, id: 'codex', displayName: 'Codex', state: 'switched', model: 'gpt-5.4' },
    { ...base, id: 'claude', displayName: 'Claude Code', state: 'drifted' },
    { ...base, id: 'antigravity', displayName: 'Antigravity', state: 'original' },
    { ...base, id: 'opencode', displayName: 'OpenCode', state: 'unsupported', notes: ['组织策略限制'] },
    { ...base, id: 'hermes', displayName: 'Hermes', state: 'not-installed', installed: false },
  ];
  let enabled = true;
  let signedIn = false;
  let keyReady = false;
  let previews = 0;
  let modelError = '';
  let failRefresh = false;
  let restoredClaude: AgentStatus | undefined;
  let holdRefresh: Promise<void> | undefined;
  const started = Promise.withResolvers<void>();
  const posts: unknown[] = [];
  const file = '/Users/demo/.config/agy/settings.json';
  await page.setRequestInterception(true);
  page.on('request', async (request) => {
    const url = new URL(request.url());
    if (url.origin !== origin) return request.abort();
    if (!url.pathname.startsWith('/api/')) return request.continue();
    const body = JSON.parse(request.postData() || '{}');
    if (request.method() === 'POST') posts.push([url.pathname, body]);
    const json = (value: unknown, status = 200) =>
      request.respond({ status, contentType: 'application/json', body: JSON.stringify(value) });
    switch (url.pathname + url.search) {
      case '/api/agents':
        return json(agents.map((a) => ({
          id: a.id, label: a.displayName, bin: a.id, installed: a.installed, models: [],
        })));
      case '/api/settings': return json({ telemetryEnabled: false });
      case '/api/account/status': return json({ signedIn });
      case '/api/agent-models/status':
        if (failRefresh) return json({ error: { message: 'Unavailable' } }, 500);
        if (holdRefresh) { started.resolve(); await holdRefresh; }
        return json({ enabled, signedIn, keyReady, agents });
      case '/api/agent-models/models?agent=claude':
        if (modelError) return json({ error: { code: modelError } }, 400);
        return json({ models: [{ id: 'claude-test', name: 'Test' }] });
      case '/api/agent-models/models?agent=antigravity':
        return json({ models: [
          { id: 'model-a', name: 'Model A' },
          { id: 'model-b', name: 'Model B', recommended: true },
        ] });
      case '/api/agent-models/preview':
        return json({
          previewId: String(++previews),
          files: [{ path: file, changes: [
            { field: 'model', before: 'default', after: body.model },
            ...['apiKey', 'auth', 'bearer', 'cookie'].map(field => ({ field, after: 'hidden-value' })),
            { field: 'environment', before: 'sk-hidden-value' },
            { field: 'config', after: 'Bearer hidden-value' },
          ] }],
          warnings: [],
        });
      case '/api/agent-models/enable':
        if (body.previewId === '1') return json({ error: { code: 'preview_expired' } }, 409);
        return json({ ...agents[2], state: 'switched', model: body.model, restartHint: '请重启 Antigravity' });
      case '/api/agent-models/restore':
        if (!enabled) {
          const agent = agents.find(a => a.id === body.agent)!;
          agent.state = 'original';
          delete agent.model;
          return json({ agents: [agent], conflicts: [] });
        }
        if (restoredClaude) return json({ agents: [restoredClaude], conflicts: [] });
        if (body.agent !== 'all') return json({ agents: [agents[2]], conflicts: [] });
        return json({
          agents: agents.map((a) => a.id === 'codex' ? { ...a, state: 'original' } : a),
          conflicts: ['model', 'env.ANTHROPIC_BASE_URL'].map((field) => ({
            agent: 'claude', file: 'C:\\Users\\demo\\.claude\\settings.json', field, current: 'must-stay-hidden',
          })),
        });
      default: return json([]);
    }
  });

  const capture = async (name: string) => {
    const dir = process.env.OPENTV_BRAIN_DIR;
    if (!dir) return;
    await mkdir(dir, { recursive: true });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.screenshot({ path: path.join(dir, name + '.png') });
  };
  const open = async () => {
    await page.goto(origin + '/settings/local');
    await page.waitForSelector('[data-agent="antigravity"]');
  };
  const text = () => page.evaluate(() => document.body.innerText);
  const doubleClick = (selector: string) => page.$eval(selector, element => {
    (element as HTMLButtonElement).click();
    (element as HTMLButtonElement).click();
  });
  const action = '[data-agent="antigravity"] button';
  const next = 'dialog footer button:last-child';
  await open();
  assert.equal(await page.$$eval('[data-agent]', (rows) => rows.length), 5);
  assert.match(await text(), /请先登录/);
  assert.ok(await page.$(action + ':disabled'));
  assert.ok(await page.$('[data-agent="claude"] button:enabled'));
  signedIn = true;
  await open();
  assert.match(await text(), /重新授权/);
  assert.ok(await page.$(action + ':disabled'));
  await capture('authorization');

  keyReady = true;
  await open();
  assert.match(await text(), /组织策略限制/);
  assert.ok(await page.$('[data-agent="opencode"] button:disabled'));
  assert.ok(await page.$('[data-agent="hermes"] button:disabled'));
  await capture('overview');
  const drifted = '[data-agent="claude"] button:enabled';
  assert.equal(await page.$$eval(drifted, buttons => buttons.length), 2);
  for (const [code, message] of [
    ['link_failed', '拉取 GO 模型失败'], ['forbidden', '仅允许从本机'],
    ['invalid_request', '请求无效'], ['write_failed', '文件权限或配置文件格式'],
    ['invalid_state', '切换记录已损坏'], ['recovery_failed', '请检查备份后重试'], ['lock_lost', '配置文件锁已失效'],
  ]) {
    modelError = code;
    await page.click(drifted + ':last-child');
    await page.waitForSelector('dialog [role="alert"]');
    assert.ok((await text()).includes(message));
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog', { hidden: true });
  }
  modelError = '';
  await page.click(drifted + ':last-child');
  const modelSelect = 'dialog [data-testid="go-model-select"]:enabled';
  await page.waitForSelector(modelSelect);
  assert.equal(await page.$eval(modelSelect, el => el.getAttribute('data-value')), 'claude-test');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog', { hidden: true });
  await page.click(action);
  await page.waitForSelector(modelSelect);
  assert.equal(await page.$eval(modelSelect, el => el.getAttribute('data-value')), 'model-b');
  assert.ok(await page.$eval(modelSelect, el => getComputedStyle(el).borderRadius === '8px'));
  assert.match(await text(), /OpenDesign GO 模型/);
  await page.$eval('dialog', dialog => dialog.close());
  await page.waitForSelector('dialog', { hidden: true });
  await page.click(action);
  await page.waitForSelector(modelSelect);
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog', { hidden: true });
  assert.equal(new URL(page.url()).pathname, '/settings/local');
  assert.deepEqual(posts, []);
  await page.click(action);
  await page.waitForSelector(modelSelect);
  await page.click(modelSelect);
  const modelA = 'dialog [data-testid="go-model-select-option-model-a"]';
  await page.waitForSelector(modelA, { visible: true });
  await page.keyboard.press('Escape');
  await page.waitForSelector(modelA, { hidden: true });
  assert.ok(await page.$('dialog[open]'), 'Escape closes the dropdown before the dialog');
  await page.click(modelSelect);
  await page.locator(modelA).click();
  await doubleClick(next);
  await page.waitForSelector('.otv-go-file');
  assert.match(await text(), /使用 OpenDesign GO 期间，Antigravity 无法使用 Google 登录/);
  assert.doesNotMatch(await text(), /hidden-value/);
  assert.match(await text(), /钱包按量扣费/);
  assert.match(await text(), /终端里也会生效/);
  assert.match(await text(), /apiKey/);
  assert.match(await text(), /••••••/);
  const target = { agent: 'antigravity', model: 'model-a' };
  assert.deepEqual(posts, [['/api/agent-models/preview', target]]);
  await capture('preview');
  await doubleClick(next);
  await page.waitForSelector('dialog [role="alert"]');
  assert.match(await text(), /预览已过期/);
  await doubleClick(next);
  await page.waitForSelector('.otv-go-file');
  await doubleClick(next);
  await page.waitForSelector('[data-agent="antigravity"] [data-state="switched"]');
  assert.match(await text(), /请重启 Antigravity/);
  assert.deepEqual(posts.at(-1), ['/api/agent-models/enable', { ...target, previewId: '2' }]);
  assert.equal(posts.length, 4);
  await capture('switched');
  await doubleClick(action);
  await page.waitForSelector('[data-agent="antigravity"] [data-state="original"]');
  assert.deepEqual(posts.at(-1), ['/api/agent-models/restore', { agent: 'antigravity' }]);

  assert.equal(posts.length, 5);
  await page.click('.otv-sc-list-scroll .otv-sc-list-item');
  await page.waitForFunction(() => document.body.innerText.includes('已切到 OpenDesign GO，模型跟随 GO 设置'));
  await page.evaluate(() => {
    localStorage.setItem('opentv.locale', 'en-US');
    localStorage.setItem('opentv.theme', 'light');
  });
  signedIn = false;
  agents[3].notes = ['Managed by your organization'];
  await open();
  const refresh = '.otv-go button[aria-label="Refresh status"]';
  const restoreAll = '.otv-go .otv-sc-card-head > button';
  let release!: () => void;
  holdRefresh = new Promise<void>(resolve => { release = resolve; });
  await page.waitForSelector(refresh + ':enabled');
  await page.$eval(refresh, el => (el as HTMLButtonElement).click());
  await started.promise;
  await doubleClick(restoreAll);
  await page.waitForSelector('[role="alert"]');
  assert.deepEqual(posts.at(-1), ['/api/agent-models/restore', { agent: 'all' }]);
  assert.equal((await text()).match(/not restored automatically/g)?.length, 2);
  assert.doesNotMatch(await text(), /must-stay-hidden/);
  assert.equal(posts.length, 6);
  const finished = page.waitForResponse(res => res.url().endsWith('/agent-models/status'));
  release();
  await finished;
  await page.waitForSelector('[data-agent="codex"] [data-state="original"]');
  await capture('conflicts');
  failRefresh = true;
  await page.waitForSelector(refresh + ':enabled');
  await page.$eval(refresh, el => (el as HTMLButtonElement).click());
  await page.waitForFunction(() => document.body.innerText.includes('Could not load Agent status'));
  assert.doesNotMatch(await text(), /not restored automatically/);
  assert.equal(await page.$$eval('[data-agent]', rows => rows.length), 5);
  assert.ok(await page.$('[data-agent="codex"] [data-state="original"]'));

  // Only Claude has a saved change. Neither sign-in nor current CLI availability is required to restore it.
  failRefresh = false;
  holdRefresh = undefined;
  agents[0] = { ...agents[0], state: 'original', model: undefined };
  const claude = '[data-agent="claude"]';
  for (const installed of [true, false]) {
    const notes = installed ? ['Environment overrides Claude settings'] : [];
    agents[1] = { ...agents[1], installed, notes, state: installed ? 'switched' : 'drifted' };
    restoredClaude = { ...agents[1], state: installed ? 'unsupported' : 'not-installed' };
    await open();
    const row = await page.$eval(claude, el => (el as HTMLElement).innerText);
    assert.ok(row.includes(installed ? notes[0] : 'Not installed'));
    if (installed) assert.ok(row.includes('GO configuration saved'));
    assert.equal(await page.$eval(claude + ' button:enabled', el => el.textContent?.trim()), 'Restore original');
    assert.ok(await page.$(restoreAll + ':enabled'));
    await page.click(installed ? claude + ' button:enabled' : restoreAll);
    await page.waitForSelector(claude + ` [data-state="${restoredClaude.state}"]`);
    assert.deepEqual(posts.at(-1), ['/api/agent-models/restore', { agent: installed ? 'claude' : 'all' }]);
    assert.ok(await page.$(restoreAll + ':disabled'));
    assert.ok(!(await page.$eval(claude, el => el.textContent))?.includes('Restore original'));
  }

  await t.test('initial status failure offers retry without exposing switching', async () => {
    enabled = false;
    failRefresh = true;
    agents[0] = { ...agents[0], state: 'switched', model: 'gpt-5.4' };
    await page.goto(origin + '/settings/local');
    const alert = '[data-testid="settings-agents-panel"] [role="alert"]';
    await page.waitForSelector(alert + ' button:enabled');
    assert.match(await page.$eval(alert, el => el.textContent), /Could not load Agent status/);
    assert.equal(await page.$eval(alert + ' button', el => el.textContent.trim()), 'Retry');
    assert.equal(await page.$('.otv-go, [data-agent]'), null);
    assert.doesNotMatch(await text(), /OpenDesign GO/);
    failRefresh = false;
    await page.click(alert + ' button');
    await page.waitForSelector('[data-agent="codex"] button:enabled');
    assert.equal(await page.$(alert), null);
    assert.match(await text(), /Restore original/);
    assert.doesNotMatch(await text(), /OpenDesign GO/);
  });

  await t.test('disabled switching only exposes saved changes until restored', async () => {
    enabled = false;
    agents[0] = { ...agents[0], state: 'switched', model: 'gpt-5.4' };
    agents[1] = { ...agents[1], state: 'drifted' };
    await page.goto(origin + '/settings/local');
    await page.waitForSelector('[data-agent="codex"] button');
    const panel = '[data-testid="settings-agents-panel"]';
    const panelText = () => page.$eval(panel, el => (el as HTMLElement).innerText);
    assert.doesNotMatch(await panelText(), /OpenDesign GO|Restore all|gpt-5.4/);
    assert.deepEqual(await page.$$eval('[data-agent] button', buttons => buttons.map(b => b.textContent?.trim())),
      ['Restore original', 'Restore original']);
    for (const agent of ['codex', 'claude']) {
      const row = `[data-agent="${agent}"]`;
      await page.click(row + ' button');
      await page.waitForSelector(row, { hidden: true });
      assert.deepEqual(posts.at(-1), ['/api/agent-models/restore', { agent }]);
    }
    const loaded = page.waitForResponse(r => r.url().endsWith('/agent-models/status'));
    await page.reload();
    await loaded;
    await page.waitForSelector('.otv-sc-list-scroll [data-active="true"]');
    assert.ok(await page.$('.otv-sc-detail-header'));
    assert.equal(await page.$('.otv-go, [data-agent]'), null);
    assert.doesNotMatch(await panelText(), /OpenDesign GO|Restore original|Restore all/);
  });
});
