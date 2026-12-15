import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from '../server/index.ts';
import { OpenTvTracker } from '../server/tracking.ts';
import {
  DEFAULT_TRACERT_ENDPOINT,
  injectTrackingRuntimeConfigIntoHtml,
  isAutomatedTestRuntime,
  isTelemetryForceDisabled,
  normalizeTracertEnvironment,
  parseBrowserTrackingRuntimeConfig,
  parseTracertEndpoint,
  parseTracertSpmA,
  readTrackingRuntimeConfigFromDocument,
  sanitizeTrackingProperties,
} from '../shared/tracking-config.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_DIST_DIR = path.join(REPO_ROOT, 'web', 'dist');
const CHROME_PATH =
  process.env.CHROME_PATH ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

interface MockCollectorBatch {
  schema_version: number;
  spmA: string | number;
  batch: Array<{
    id: string;
    type: string;
    event?: string;
    identity?: {
      anonymous_id?: string | null;
      user_id?: string | null;
      session_id?: string | null;
      device_id?: string | null;
    };
    context?: {
      environment?: string;
      app_version?: string;
      sdk?: { name?: string; version?: string };
      page?: { path?: string; url?: string };
    };
    properties?: Record<string, unknown>;
  }>;
}

interface MockCollectorHandle {
  url: string;
  batches: MockCollectorBatch[];
  events: MockCollectorBatch['batch'];
  reset: () => void;
  close: () => Promise<void>;
}

async function startMockCollector(): Promise<MockCollectorHandle> {
  const batches: MockCollectorBatch[] = [];
  const events: MockCollectorBatch['batch'] = [];

  const server: Server = createHttpServer((req, res) => {
    const origin = req.headers.origin;
    const corsHeaders: Record<string, string> = origin
      ? {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
          Vary: 'Origin',
        }
      : {};

    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }

    if (req.method !== 'POST' || req.url !== '/t/events') {
      res.writeHead(404, { 'Content-Type': 'application/json', ...corsHeaders });
      res.end(JSON.stringify({ error: 'Not found' }));
      return;
    }

    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const payload = JSON.parse(raw) as MockCollectorBatch;
        batches.push(payload);
        const batchList = Array.isArray(payload.batch) ? payload.batch : [];
        events.push(...batchList);

        res.writeHead(200, { 'Content-Type': 'application/json', ...corsHeaders });
        res.end(
          JSON.stringify({
            schema_version: 1,
            request_id: randomUUID(),
            results: batchList.map((item, index) => ({
              index,
              id: item.id,
              status: 'accepted',
            })),
          }),
        );
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json', ...corsHeaders });
        res.end(JSON.stringify({ error: 'Invalid JSON' }));
      }
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${addr.port}/t/events`,
    batches,
    events,
    reset: () => {
      batches.length = 0;
      events.length = 0;
    },
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 8_000,
  intervalMs = 50,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  assert.ok(predicate(), `Condition not met within ${timeoutMs}ms`);
}

describe('OpenTV Tracert Tracking Integration Tests', () => {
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

  it('validates config parsing, environment gates, property sanitization, and HTML injection', () => {
    assert.equal(parseTracertSpmA(9), 9);
    assert.equal(parseTracertSpmA('9'), 9);
    assert.equal(parseTracertSpmA('open-tv'), 'open-tv');
    assert.equal(parseTracertSpmA(0), null);
    assert.equal(parseTracertSpmA(-1), null);
    assert.equal(parseTracertSpmA(''), null);
    assert.equal(parseTracertSpmA(null), null);

    assert.equal(parseTracertEndpoint(undefined), DEFAULT_TRACERT_ENDPOINT);
    assert.equal(parseTracertEndpoint(''), DEFAULT_TRACERT_ENDPOINT);
    assert.equal(
      parseTracertEndpoint('https://tracert-analytics.com/t/events'),
      'https://tracert-analytics.com/t/events',
    );
    assert.equal(
      parseTracertEndpoint('http://127.0.0.1:8787/t/events'),
      'http://127.0.0.1:8787/t/events',
    );
    assert.equal(parseTracertEndpoint('/t/events'), '/t/events');
    assert.equal(parseTracertEndpoint('/t/events', { allowRelative: false }), null);
    assert.equal(parseTracertEndpoint('http://example.com/t/events'), null);
    assert.equal(parseTracertEndpoint('https://tracert-analytics.com/t/events?foo=1'), null);
    assert.equal(parseTracertEndpoint('https://user:pass@tracert-analytics.com/t/events'), null);

    assert.equal(normalizeTracertEnvironment(undefined), 'prod');
    assert.equal(normalizeTracertEnvironment('production'), 'prod');
    assert.equal(normalizeTracertEnvironment('test'), 'test');
    assert.equal(normalizeTracertEnvironment('staging'), null);

    assert.equal(isTelemetryForceDisabled({ OPENTV_TELEMETRY: '0' }), true);
    assert.equal(isTelemetryForceDisabled({ OPENTV_TELEMETRY: 'off' }), true);
    assert.equal(isTelemetryForceDisabled({ DO_NOT_TRACK: '1' }), true);
    assert.equal(isTelemetryForceDisabled({ OPENTV_TELEMETRY: '1' }), false);

    assert.equal(isAutomatedTestRuntime({ NODE_ENV: 'test' }, []), true);
    assert.equal(isAutomatedTestRuntime({ NODE_TEST_CONTEXT: 'child-v8' }, []), true);
    assert.equal(isAutomatedTestRuntime({ JEST_WORKER_ID: '1' }, []), true);
    assert.equal(isAutomatedTestRuntime({ CI: 'true' }, []), true);
    assert.equal(isAutomatedTestRuntime({}, ['--test']), true);
    assert.equal(isAutomatedTestRuntime({}, ['--test-reporter=spec']), true);
    assert.equal(isAutomatedTestRuntime({ NODE_ENV: 'production' }, []), false);

    const sanitized = sanitizeTrackingProperties({
      product: 'opentv',
      duration_ms: 120,
      badNum: Number.NaN,
      undefKey: undefined,
      prompt: 'secret story prompt',
      apiKey: 'sk-1234',
      email: 'user@example.com',
      rootDir: '/Users/alice/secret',
      nested: {
        token: 'bearer-xyz',
        safe: 'ok',
      },
    });
    assert.deepEqual(sanitized, {
      product: 'opentv',
      duration_ms: 120,
      nested: { safe: 'ok' },
    });

    const nullProto = Object.assign(Object.create(null), {
      product: 'opentv',
      prompt: 'secret',
      source: 'blank',
    }) as Record<string, unknown>;
    assert.deepEqual(sanitizeTrackingProperties(nullProto), {
      product: 'opentv',
      source: 'blank',
    });

    const runtimeCfg = parseBrowserTrackingRuntimeConfig({
      enabled: true,
      locked: false,
      reason: null,
      tracert: {
        spmA: '9',
        endpoint: 'https://tracert-analytics.com/t/events',
        environment: 'test',
        appVersion: '0.1.0',
      },
    });
    assert.ok(runtimeCfg?.enabled);
    assert.equal(runtimeCfg?.tracert?.spmA, 9);

    const injected = injectTrackingRuntimeConfigIntoHtml(
      '<!doctype html><html><head><title>OpenTV</title></head><body></body></html>',
      runtimeCfg!,
    );
    assert.ok(injected.includes('id="opentv-tracking-config"'));
    const match = injected.match(/<script[^>]*id="opentv-tracking-config"[^>]*>([\s\S]*?)<\/script>/);
    assert.ok(match);
    const parsedFromDoc = readTrackingRuntimeConfigFromDocument({
      getElementById: (id) => (id === 'opentv-tracking-config' ? { textContent: match![1] } : null),
    });
    assert.deepEqual(parsedFromDoc, runtimeCfg);
  });

  it('fails closed when unconfigured or locked by environment variables', async () => {
    const cfgDir = await makeTempDir('opentv-track-closed-');
    const defaultTracker = new OpenTvTracker({
      configDir: cfgDir,
      env: {},
      execArgv: [],
    });
    assert.equal(defaultTracker.isConfigured(), false);
    assert.equal(defaultTracker.isActive(), false);
    assert.deepEqual(defaultTracker.getBrowserRuntimeConfig(), {
      enabled: false,
      locked: false,
      reason: 'unconfigured',
      tracert: null,
    });

    const lockedTracker = new OpenTvTracker({
      configDir: cfgDir,
      env: { OPENTV_TRACERT_SPM_A: '9', DO_NOT_TRACK: '1' },
      execArgv: [],
    });
    assert.equal(lockedTracker.isLocked(), true);
    assert.equal(lockedTracker.isActive(), false);
    assert.deepEqual(lockedTracker.getBrowserRuntimeConfig(), {
      enabled: false,
      locked: true,
      reason: 'environment',
      tracert: null,
    });

    const ciTracker = new OpenTvTracker({
      configDir: cfgDir,
      env: { OPENTV_TRACERT_SPM_A: '9', CI: 'true' },
      execArgv: [],
    });
    assert.equal(ciTracker.isActive(), false);
    // Disabled/unconfigured trackers must NOT lazily write tracking-identity.json to disk
    assert.equal(existsSync(path.join(cfgDir, 'tracking-identity.json')), false);

    // Relative endpoint is safe for browser config and must never throw on server capture()
    const relTracker = new OpenTvTracker({
      configDir: cfgDir,
      spmA: 9,
      endpoint: '/t/events',
      environment: 'test',
      appVersion: 'v'.repeat(200),
      forceAllowInTests: true,
    });
    assert.equal(relTracker.getBrowserRuntimeConfig().tracert?.endpoint, '/t/events');
    assert.equal(relTracker.getBrowserRuntimeConfig().tracert?.appVersion.length, 128);
    assert.doesNotThrow(() => relTracker.capture('relative_endpoint_noop', { ok: true }));

    // Live disk config sync + corrupt config fail-closed (for long-lived MCP stdio processes)
    const liveCfgPath = path.join(cfgDir, 'mcp-config.json');
    await writeFile(liveCfgPath, JSON.stringify({ settings: { telemetryEnabled: true } }), 'utf8');
    const liveTracker = new OpenTvTracker({
      configFilePath: liveCfgPath,
      spmA: 9,
      endpoint: 'http://127.0.0.1:9/t/events',
      environment: 'test',
      forceAllowInTests: true,
    });
    assert.equal(liveTracker.isActive(), true);
    await new Promise((r) => setTimeout(r, 20));
    await writeFile(liveCfgPath, JSON.stringify({ settings: { telemetryEnabled: false } }), 'utf8');
    assert.equal(liveTracker.isActive(), false);
    await new Promise((r) => setTimeout(r, 20));
    await writeFile(liveCfgPath, '{corrupt json', 'utf8');
    assert.equal(liveTracker.isActive(), false);

    await defaultTracker.shutdown();
    await lockedTracker.shutdown();
    await ciTracker.shutdown();
    await relTracker.shutdown();
    await liveTracker.shutdown();
  });

  it('reports server & MCP events to mock Tracert Collector with session correlation and opt-out gate', async () => {
    const collector = await startMockCollector();
    const projectsRoot = await makeTempDir('opentv-track-proj-');
    const cfgDir = await makeTempDir('opentv-track-cfg-');

    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: projectsRoot,
      configPath: path.join(cfgDir, 'config.json'),
      templatesPath: path.join(cfgDir, 'templates.json'),
      enableWatcher: false,
      tracking: {
        spmA: 99,
        endpoint: collector.url,
        environment: 'test',
        flushIntervalMs: 50,
        batchSize: 1,
        forceAllowInTests: true,
      },
    });

    try {
      const { url } = await handle.listen(0, '127.0.0.1');

      // 1. Runtime tracking config endpoint exposes safe public config
      const cfgRes = await fetch(`${url}/api/tracking/config`);
      assert.equal(cfgRes.status, 200);
      const cfgJson = (await cfgRes.json()) as Record<string, unknown>;
      assert.equal(cfgJson.enabled, true);
      assert.equal((cfgJson.tracert as Record<string, unknown>).spmA, 99);
      assert.equal((cfgJson.tracert as Record<string, unknown>).environment, 'test');

      // 2. Project creation propagates browser session/anon headers & strips prompt content
      const createRes = await fetch(`${url}/api/projects`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Tracert-Session-Id': 'sess-corr-1',
          'X-Tracert-Anonymous-Id': 'anon-corr-1',
          'X-OpenTV-Surface': 'desktop',
        },
        body: JSON.stringify({
          name: 'Tracert Smoke Drama',
          kind: 'short-drama',
          aspectRatio: '9:16',
          initialPrompt: 'TOP_SECRET_PROMPT_NEVER_SEND',
        }),
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()) as { project: { id: string } };

      // 3. Project ZIP export triggers export_finished
      const exportRes = await fetch(`${url}/api/projects/${created.project.id}/export`, {
        headers: {
          'X-Tracert-Session-Id': 'sess-corr-1',
          'X-Tracert-Anonymous-Id': 'anon-corr-1',
        },
      });
      assert.equal(exportRes.status, 200);
      await exportRes.arrayBuffer();

      // 4. MCP HTTP tool call triggers tool_call_finished
      const mcpRes = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'opentv_list_projects', arguments: {} },
        }),
      });
      assert.equal(mcpRes.status, 200);

      await handle.tracker.flush(3000);
      await waitForCondition(() => collector.events.length >= 3);

      const workCreated = collector.events.find((e) => e.event === 'work_created');
      assert.ok(workCreated, 'Expected work_created event');
      assert.equal(workCreated.identity?.session_id, 'sess-corr-1');
      assert.equal(workCreated.identity?.anonymous_id, 'anon-corr-1');
      assert.equal(workCreated.context?.environment, 'test');
      assert.equal(workCreated.properties?.product, 'opentv');
      assert.equal(workCreated.properties?.surface, 'desktop');
      assert.equal(workCreated.properties?.source, 'blank');
      assert.ok(
        !JSON.stringify(collector.batches).includes('TOP_SECRET_PROMPT_NEVER_SEND'),
        'Prompt content must never appear in Tracert payload',
      );

      const exportEvt = collector.events.find((e) => e.event === 'export_finished');
      assert.ok(exportEvt, 'Expected export_finished event');
      assert.equal(exportEvt.properties?.export_kind, 'project_zip');
      assert.equal(exportEvt.properties?.outcome, 'success');

      const mcpEvt = collector.events.find((e) => e.event === 'tool_call_finished');
      assert.ok(mcpEvt, 'Expected tool_call_finished event');
      assert.equal(mcpEvt.properties?.tool_name, 'opentv_list_projects');
      assert.equal(mcpEvt.properties?.transport, 'http');
      assert.equal(mcpEvt.properties?.surface, 'external_mcp');
      assert.equal(mcpEvt.properties?.outcome, 'success');

      // 5. Disabling telemetry via /api/settings stops all subsequent server reporting
      const disableRes = await fetch(`${url}/api/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ telemetryEnabled: false }),
      });
      assert.equal(disableRes.status, 200);
      assert.equal(handle.tracker.isActive(), false);

      collector.reset();
      const createDisabledRes = await fetch(`${url}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Should Not Track' }),
      });
      assert.equal(createDisabledRes.status, 201);
      await handle.tracker.flush(1000);
      assert.equal(collector.events.length, 0, 'Expected 0 events while telemetryEnabled=false');

      // 6. Re-enabling telemetry resumes reporting cleanly
      const enableRes = await fetch(`${url}/api/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ telemetryEnabled: true }),
      });
      assert.equal(enableRes.status, 200);
      assert.equal(handle.tracker.isActive(), true);

      // 6b. Request with browser DNT / Sec-GPC / X-OpenTV-DNT header suppresses server-side capture
      collector.reset();
      const dntRes = await fetch(`${url}/api/projects`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-OpenTV-DNT': '1',
        },
        body: JSON.stringify({ name: 'DNT Project' }),
      });
      assert.equal(dntRes.status, 201);
      await handle.tracker.flush(1000);
      assert.equal(collector.events.length, 0, 'Expected 0 events when request carries DNT header');

      const createResumedRes = await fetch(`${url}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Resumed Project' }),
      });
      assert.equal(createResumedRes.status, 201);
      await handle.tracker.flush(3000);
      await waitForCondition(() => collector.events.some((e) => e.event === 'work_created'));
    } finally {
      await handle.close();
      await collector.close();
    }
  });

  it('captures browser page_view, propagates session headers, respects privacy toggle, and lazy-skips SDK when unconfigured', async (t) => {
    const indexPath = path.join(WEB_DIST_DIR, 'index.html');
    if (!existsSync(indexPath) || !existsSync(CHROME_PATH)) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }

    // Part A: Unconfigured server does NOT load vendor-tracking chunk at all
    const unconfiguredProj = await makeTempDir('opentv-track-unconf-proj-');
    const unconfiguredCfg = await makeTempDir('opentv-track-unconf-cfg-');
    const unconfiguredHandle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: unconfiguredProj,
      configPath: path.join(unconfiguredCfg, 'config.json'),
      templatesPath: path.join(unconfiguredCfg, 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      enableWatcher: false,
    });

    const browser = await puppeteer.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu'],
    });

    try {
      const { url: unconfUrl } = await unconfiguredHandle.listen(0, '127.0.0.1');
      const unconfPage = await browser.newPage();
      const unconfAssets: string[] = [];
      unconfPage.on('response', (res) => {
        const parsed = new URL(res.url());
        if (parsed.pathname.startsWith('/assets/')) unconfAssets.push(parsed.pathname);
      });
      await unconfPage.goto(unconfUrl, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await unconfPage.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.ok(
        !unconfAssets.some((p) => p.includes('vendor-tracking')),
        `Expected unconfigured mode not to load vendor-tracking chunk, saw: ${unconfAssets.join(', ')}`,
      );
      await unconfPage.close();
    } finally {
      await unconfiguredHandle.close();
    }

    // Part B: Configured server sends browser page_view, correlates session with API, and honors opt-out toggle
    const collector = await startMockCollector();
    const projectsRoot = await makeTempDir('opentv-track-e2e-proj-');
    const cfgDir = await makeTempDir('opentv-track-e2e-cfg-');
    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: projectsRoot,
      configPath: path.join(cfgDir, 'config.json'),
      templatesPath: path.join(cfgDir, 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      enableWatcher: false,
      tracking: {
        spmA: 99,
        endpoint: collector.url,
        environment: 'test',
        flushIntervalMs: 50,
        batchSize: 1,
        forceAllowInTests: true,
      },
    });

    try {
      const { url } = await handle.listen(0, '127.0.0.1');
      const page = await browser.newPage();
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => {
        pageErrors.push(err instanceof Error ? err.message : String(err));
      });

      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });

      await waitForCondition(
        () => collector.events.some((e) => e.event === 'page_view' && e.context?.page?.path === '/'),
        10_000,
      );

      // Navigate via History router -> automatic second page_view for /plugins
      await page.click('[data-testid="nav-plugins"]');
      await page.waitForSelector('[data-testid="plugins-view"]', { timeout: 10_000 });
      await waitForCondition(
        () =>
          collector.events.some(
            (e) => e.event === 'page_view' && e.context?.page?.path === '/plugins',
          ),
        10_000,
      );

      // Navigate to /skills -> verify automatic page_view and skill_marketplace element_clicked without PII
      await page.click('[data-testid="nav-skills"]');
      await page.waitForSelector('[data-testid="skills-view"]', { timeout: 10_000 });
      await page.waitForSelector('[data-testid="skills-cat-film-directing"]', { timeout: 10_000 });
      await page.click('[data-testid="skills-cat-film-directing"]');
      await waitForCondition(
        () =>
          collector.events.some(
            (e) =>
              e.event === 'element_clicked' &&
              e.properties?.area === 'skill_marketplace' &&
              e.properties?.element === 'filter_category' &&
              e.properties?.category === 'film-directing',
          ),
        10_000,
      );

      const browserPageView = collector.events.find(
        (e) => e.event === 'page_view' && e.context?.page?.path === '/plugins',
      );
      assert.ok(browserPageView);
      assert.equal(browserPageView.properties?.product, 'opentv');
      assert.equal(browserPageView.properties?.surface, 'web');
      assert.equal(browserPageView.context?.environment, 'test');

      // Trigger a same-origin API call from the browser and verify X-Tracert-* session propagation
      const createFromBrowserStatus = await page.evaluate(async () => {
        const res = await fetch('/api/projects', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Browser Correlated Project' }),
        });
        return res.status;
      });
      assert.equal(createFromBrowserStatus, 201);
      await handle.tracker.flush(3000);
      await waitForCondition(() => collector.events.some((e) => e.event === 'work_created'));

      const correlatedWork = collector.events.find((e) => e.event === 'work_created');
      assert.ok(correlatedWork);
      assert.equal(
        correlatedWork.identity?.session_id,
        browserPageView.identity?.session_id,
        'Server work_created should share browser Tracert session_id via httpPropagation',
      );
      assert.equal(
        correlatedWork.identity?.anonymous_id,
        browserPageView.identity?.anonymous_id,
        'Server work_created should share browser Tracert anonymous_id via httpPropagation',
      );

      // Turn OFF telemetry in Settings -> Privacy & data -> Help us improve
      await page.goto(`${url}/settings/privacy`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="telemetry-toggle"]', { timeout: 10_000 });
      const checkedBefore = await page.$eval(
        '[data-testid="telemetry-toggle"]',
        (el) => el.getAttribute('aria-checked'),
      );
      assert.equal(checkedBefore, 'true');

      await page.click('[data-testid="telemetry-toggle"]');
      await waitForCondition(() => !handle.tracker.isActive(), 5_000);
      await new Promise((resolve) => setTimeout(resolve, 200));
      collector.reset();

      // Navigate after opt-out -> 0 browser events should be sent
      await page.goto(`${url}/usage`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="usage-view"]', { timeout: 10_000 });
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(collector.events.length, 0, 'Expected 0 events after user opt-out');
      assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
      await page.close();
    } finally {
      await browser.close();
      await handle.close();
      await collector.close();
    }
  });
});
