import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import puppeteer from 'puppeteer-core';
import { createServer } from '../server/index.ts';
import { clearOpenDesignCaches } from '../server/providers/opendesign.ts';
import {
  OpenTvTracker,
  readTrackingIdentitySync,
  saveInstallationAttribution,
} from '../server/tracking.ts';
import {
  buildOpenDesignOutboundUrl,
  buildUtmContextAttribution,
  buildUtmEventProperties,
  buildUtmSnapshotHeaders,
  DEFAULT_TRACERT_ENDPOINT,
  injectTrackingRuntimeConfigIntoHtml,
  isAutomatedTestRuntime,
  isTelemetryForceDisabled,
  normalizeTracertEnvironment,
  parseBrowserTrackingRuntimeConfig,
  parseTracertEndpoint,
  parseTracertSpmA,
  parseUtmFromSearchParams,
  parseUtmSource,
  readTrackingRuntimeConfigFromDocument,
  resolveEffectiveUtmTouch,
  sanitizeTrackingProperties,
} from '../shared/tracking-config.ts';

const execFileAsync = promisify(execFile);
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
      attribution?: Record<string, unknown>;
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
    assert.equal(parseTracertSpmA('0'), null);
    assert.equal(parseTracertSpmA('-1'), null);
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

  it('validates UTM parsing, whitelist sanitization, effective-touch resolution, and outbound conversion URLs', () => {
    assert.equal(parseUtmSource('producthunt'), 'producthunt');
    assert.equal(parseUtmSource('x.com_launch-2026'), 'x.com_launch-2026');
    assert.equal(parseUtmSource('alice@example.com'), null);
    assert.equal(parseUtmSource('/Users/alice/secret'), null);
    assert.equal(parseUtmSource('<script>alert(1)</script>'), null);
    assert.equal(parseUtmSource('has space'), null);
    assert.equal(parseUtmSource('a'.repeat(65)), null);

    const parsed = parseUtmFromSearchParams(
      '?utm_source=xcom&utm_medium=social&utm_campaign=launch_20261216&utm_content=hero_card&utm_term=ai_drama&ref=kol_1',
      {
        referrer: 'https://t.co/secret-path?email=user@example.com',
        currentHost: '127.0.0.1',
        capturedAt: '2026-12-15T10:00:00.000Z',
      },
    );
    assert.deepEqual(parsed, {
      utm_source: 'xcom',
      utm_medium: 'social',
      utm_campaign: 'launch_20261216',
      utm_content: 'hero_card',
      utm_term: 'ai_drama',
      ref: 'kol_1',
      referring_domain: 't.co',
      captured_at: '2026-12-15T10:00:00.000Z',
    });

    // Same-host and non-http referrers + invalid PII params are discarded cleanly
    const rejected = parseUtmFromSearchParams(
      '?utm_source=alice@example.com&utm_campaign=/Users/secret&ref=bad value',
      {
        referrer: 'http://127.0.0.1:41730/projects',
        currentHost: '127.0.0.1',
      },
    );
    assert.equal(rejected, null);

    // Partial explicit session UTM starts a fresh campaign touch without backfilling old first-touch fields
    const firstTouch = parsed!;
    const sessionUtm = {
      utm_source: 'reddit',
      utm_medium: 'post',
    };
    assert.deepEqual(resolveEffectiveUtmTouch({ firstTouch, sessionUtm }), sessionUtm);
    const props = buildUtmEventProperties({ firstTouch, sessionUtm });
    assert.equal(props.utm_source, 'reddit');
    assert.equal(props.od_utm_source, 'reddit');
    assert.equal(props.utm_medium, 'post');
    assert.equal(props.utm_campaign, undefined);
    assert.equal(props.first_touch_source, 'xcom');
    assert.equal(props.first_utm_source, 'xcom');
    assert.equal(props.first_utm_campaign, 'launch_20261216');
    assert.equal(props.first_utm_content, 'hero_card');
    assert.equal(props.first_utm_ref, 'kol_1');
    assert.equal(props.session_source, 'reddit');
    assert.equal(props.session_utm_source, 'reddit');

    const ctxAttr = buildUtmContextAttribution({ firstTouch, sessionUtm });
    assert.equal(ctxAttr?.utm_source, 'reddit');
    assert.equal(ctxAttr?.od_utm_source, 'reddit');

    // buildUtmSnapshotHeaders propagates both first_touch and session headers together,
    // and omits session headers on returning direct visits
    const combinedHeaders = buildUtmSnapshotHeaders({ firstTouch, sessionUtm });
    assert.equal(combinedHeaders['x-opentv-first-utm-source'], 'xcom');
    assert.equal(combinedHeaders['x-opentv-first-utm-campaign'], 'launch_20261216');
    assert.equal(combinedHeaders['x-opentv-first-ref'], 'kol_1');
    assert.equal(combinedHeaders['x-opentv-utm-source'], 'reddit');
    assert.equal(combinedHeaders['x-opentv-utm-medium'], 'post');
    assert.equal(combinedHeaders['x-opentv-utm-scope'], 'session');

    const directReturnHeaders = buildUtmSnapshotHeaders({ firstTouch, sessionUtm: null });
    assert.equal(directReturnHeaders['x-opentv-first-utm-source'], 'xcom');
    assert.equal(directReturnHeaders['x-opentv-utm-source'], undefined);
    assert.equal(directReturnHeaders['x-opentv-utm-scope'], undefined);

    // sanitizeTrackingProperties preserves all UTM & outbound fields while still stripping raw `content`
    const sanitized = sanitizeTrackingProperties({
      ...props,
      utm_content: 'hero_card',
      hook_id: 'pricing_modal_plans',
      entry_id: '11111111-1111-4111-8111-111111111111',
      od_entry_source: 'opentv_pricing_modal_plans',
      content: 'SECRET_USER_MESSAGE_MUST_STRIP',
    });
    assert.equal(sanitized.utm_content, 'hero_card');
    assert.equal(sanitized.first_utm_content, 'hero_card');
    assert.equal(sanitized.hook_id, 'pricing_modal_plans');
    assert.equal(sanitized.entry_id, '11111111-1111-4111-8111-111111111111');
    assert.equal(sanitized.content, undefined);

    // Outbound conversion links attach full AMR + UTM attribution and degrade cleanly when disabled
    const zhPricing = buildOpenDesignOutboundUrl({
      target: 'pricing',
      hookId: 'pricing_modal_plans',
      locale: 'zh-CN',
      occurredAt: '2026-12-15T12:00:00.000Z',
      telemetryEnabled: true,
    });
    const zhPricingSecond = buildOpenDesignOutboundUrl({
      target: 'pricing',
      hookId: 'pricing_modal_plans',
      locale: 'zh-CN',
      telemetryEnabled: true,
    });
    assert.notEqual(zhPricing.entryId, zhPricingSecond.entryId);
    assert.equal(zhPricing.attributed, true);
    const zhUrl = new URL(zhPricing.url);
    assert.equal(`${zhUrl.origin}${zhUrl.pathname}`, 'https://open-design.ai/zh/pricing/');
    assert.equal(zhUrl.searchParams.get('od_origin'), 'opentv');
    assert.equal(zhUrl.searchParams.get('od_entry_source'), 'opentv_pricing_modal_plans');
    assert.equal(zhUrl.searchParams.get('od_entry_id'), zhPricing.entryId);
    assert.equal(zhUrl.searchParams.get('od_entry_at'), '2026-12-15T12:00:00.000Z');
    assert.equal(zhUrl.searchParams.get('hook_id'), 'pricing_modal_plans');
    assert.equal(zhUrl.searchParams.get('utm_source'), 'opentv');
    assert.equal(zhUrl.searchParams.get('utm_medium'), 'pricing_modal');
    assert.equal(zhUrl.searchParams.get('utm_campaign'), 'pricing');
    assert.equal(zhUrl.searchParams.get('utm_content'), 'pricing_modal_plans');

    const enPricing = buildOpenDesignOutboundUrl({
      target: 'pricing',
      hookId: 'pricing_modal_plans',
      locale: 'en-US',
      telemetryEnabled: true,
    });
    assert.equal(new URL(enPricing.url).pathname, '/pricing/');

    for (const hookId of ['node_402_topup', 'node_403_upgrade', 'model_picker_upgrade', 'export_first_upgrade'] as const) {
      for (const telemetryEnabled of [true, false]) {
        const link = buildOpenDesignOutboundUrl({
          target: 'billing_plan', hookId, telemetryEnabled,
          placementId: 'tpl_studio', recommendedPlan: 'plus',
        });
        const params = new URL(link.url).searchParams;
        assert.equal(params.get('hook_id'), telemetryEnabled ? hookId : null);
        assert.equal(params.get('od_placement_id'), telemetryEnabled ? 'tpl_studio' : null);
        assert.equal(params.get('plan'), telemetryEnabled ? 'plus' : null);
      }
    }

    const optOutBilling = buildOpenDesignOutboundUrl({
      target: 'billing_recharge',
      hookId: 'pricing_modal_recharge',
      telemetryEnabled: false,
    });
    assert.equal(optOutBilling.attributed, false);
    assert.equal(optOutBilling.url, 'https://open-design.ai/cloud/dashboard?billing=recharge');
    const optOutUrl = new URL(optOutBilling.url);
    assert.equal(optOutUrl.searchParams.get('billing'), 'recharge');
    assert.equal(optOutUrl.searchParams.get('od_entry_id'), null);
    assert.equal(optOutUrl.searchParams.get('utm_source'), null);

    // Invalid Date input falls back cleanly to a valid ISO timestamp instead of throwing RangeError
    const invalidDateLink = buildOpenDesignOutboundUrl({
      target: 'go',
      hookId: 'settings_account_console',
      occurredAt: new Date('invalid-date'),
      telemetryEnabled: true,
    });
    assert.ok(Number.isFinite(Date.parse(invalidDateLink.entryAt)));
  });

  it('enforces canonical GitHub referral UTM params on OpenDesign Go links in README and install.md', async () => {
    const cases: Array<{ file: string; expectedContent: string }> = [
      { file: 'README.md', expectedContent: 'readme_en' },
      { file: 'README.zh-CN.md', expectedContent: 'readme_zh' },
      { file: 'README.ja.md', expectedContent: 'readme_ja' },
      { file: 'README.ko.md', expectedContent: 'readme_ko' },
      { file: 'install.md', expectedContent: 'install_md' },
    ];

    for (const { file, expectedContent } of cases) {
      const text = await readFile(path.join(REPO_ROOT, file), 'utf8');
      const matches = text.match(/https:\/\/go\.open-design\.ai[^\s)"'<>]*/g) ?? [];
      assert.ok(matches.length > 0, `Expected at least one go.open-design.ai link in ${file}`);
      for (const rawLink of matches) {
        const parsed = new URL(rawLink.replaceAll('&amp;', '&'));
        assert.equal(parsed.searchParams.get('utm_source'), 'github', `${file}: ${rawLink}`);
        assert.equal(parsed.searchParams.get('utm_medium'), 'referral', `${file}: ${rawLink}`);
        assert.equal(parsed.searchParams.get('utm_campaign'), 'opentv', `${file}: ${rawLink}`);
        assert.equal(parsed.searchParams.get('utm_content'), expectedContent, `${file}: ${rawLink}`);
      }
    }
  });

  it('loads default spmA=9 config and fails closed when unconfigured, in tests, or locked by env', async () => {
    const cfgDir = await makeTempDir('opentv-track-closed-');
    // Default shared/tracking-config.json now carries Prism-allocated spmA: 9
    const defaultTracker = new OpenTvTracker({
      configDir: cfgDir,
      env: {},
      execArgv: [],
    });
    assert.equal(defaultTracker.isConfigured(), true);
    assert.equal(defaultTracker.isActive(), true);
    const defaultBrowserCfg = defaultTracker.getBrowserRuntimeConfig();
    assert.equal(defaultBrowserCfg.enabled, true);
    assert.equal(defaultBrowserCfg.locked, false);
    assert.equal(defaultBrowserCfg.reason, null);
    assert.equal(defaultBrowserCfg.tracert?.spmA, 9);
    assert.equal(defaultBrowserCfg.tracert?.endpoint, DEFAULT_TRACERT_ENDPOINT);
    assert.equal(defaultBrowserCfg.tracert?.environment, 'prod');
    // Constructing a configured tracker must remain lazy and avoid writing identity before capture
    assert.equal(existsSync(path.join(cfgDir, 'tracking-identity.json')), false);

    // Blank placeholders copied from .env.example fall back to shared/tracking-config.json
    const blankEnvTracker = new OpenTvTracker({
      configDir: cfgDir,
      env: {
        OPENTV_TRACERT_SPM_A: '  ',
        OPENTV_TRACERT_ENDPOINT: '',
        OPENTV_TRACERT_ENV: '',
      },
      execArgv: [],
    });
    assert.equal(blankEnvTracker.isConfigured(), true);
    assert.equal(blankEnvTracker.getBrowserRuntimeConfig().tracert?.spmA, 9);
    assert.equal(blankEnvTracker.getBrowserRuntimeConfig().tracert?.endpoint, DEFAULT_TRACERT_ENDPOINT);
    assert.equal(blankEnvTracker.getBrowserRuntimeConfig().tracert?.environment, 'prod');

    // Explicit null or non-empty invalid spmA override fails closed
    const unconfiguredTracker = new OpenTvTracker({
      configDir: cfgDir,
      spmA: null,
      env: {},
      execArgv: [],
    });
    assert.equal(unconfiguredTracker.isConfigured(), false);
    assert.equal(unconfiguredTracker.isActive(), false);
    assert.deepEqual(unconfiguredTracker.getBrowserRuntimeConfig(), {
      enabled: false,
      locked: false,
      reason: 'unconfigured',
      tracert: null,
    });

    const invalidSpmATracker = new OpenTvTracker({
      configDir: cfgDir,
      env: { OPENTV_TRACERT_SPM_A: '0' },
      execArgv: [],
    });
    assert.equal(invalidSpmATracker.isConfigured(), false);
    assert.equal(invalidSpmATracker.isActive(), false);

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

    // Automated test and CI runtimes still fail closed even with spmA=9 in shared/tracking-config.json
    const testContextTracker = new OpenTvTracker({
      configDir: cfgDir,
      env: { NODE_TEST_CONTEXT: 'child-v8' },
      execArgv: [],
    });
    assert.equal(testContextTracker.isConfigured(), false);
    assert.equal(testContextTracker.isActive(), false);

    const ciTracker = new OpenTvTracker({
      configDir: cfgDir,
      env: { CI: 'true' },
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
    await blankEnvTracker.shutdown();
    await unconfiguredTracker.shutdown();
    await invalidSpmATracker.shutdown();
    await lockedTracker.shutdown();
    await testContextTracker.shutdown();
    await ciTracker.shutdown();
    await relTracker.shutdown();
    await liveTracker.shutdown();
  });

  it('persists install utm_source on first startup without overwriting on ordinary launches and writes nothing when disabled', async () => {
    const collector = await startMockCollector();
    const disabledDir = await makeTempDir('opentv-utm-disabled-');
    const activeDir = await makeTempDir('opentv-utm-active-');
    const markerDir = await makeTempDir('opentv-utm-marker-');

    try {
      // 1. Fail-closed under DNT / opt-out / corrupt config / default test runtime: zero disk writes
      assert.equal(
        saveInstallationAttribution(disabledDir, { utm_source: 'producthunt' }, {
          env: { DO_NOT_TRACK: '1' },
          execArgv: [],
          forceAllowInTests: true,
        }),
        null,
      );
      assert.equal(
        saveInstallationAttribution(disabledDir, { utm_source: 'producthunt' }, {
          env: { OPENTV_TELEMETRY: '0' },
          execArgv: [],
          forceAllowInTests: true,
        }),
        null,
      );
      // Unconfigured / invalid spmA and null utm on fresh install must also skip disk writes
      assert.equal(
        saveInstallationAttribution(disabledDir, { utm_source: 'producthunt' }, {
          env: { OPENTV_TRACERT_SPM_A: '0' },
          execArgv: [],
          forceAllowInTests: true,
        }),
        null,
      );
      assert.equal(
        saveInstallationAttribution(disabledDir, null, {
          env: {},
          execArgv: [],
          forceAllowInTests: true,
        }),
        null,
      );
      // Partial UTM without utm_source must NOT create an install identity with utm_source: null
      assert.equal(
        saveInstallationAttribution(disabledDir, { utm_medium: 'referral' }, {
          env: {},
          execArgv: [],
          forceAllowInTests: true,
        }),
        null,
      );
      assert.equal(existsSync(path.join(disabledDir, 'tracking-identity.json')), false);
      // Without forceAllowInTests under node --test, must also skip disk write
      assert.equal(
        saveInstallationAttribution(disabledDir, { utm_source: 'producthunt' }),
        null,
      );
      await writeFile(
        path.join(disabledDir, 'config.json'),
        JSON.stringify({ settings: { telemetryEnabled: false } }),
        'utf8',
      );
      assert.equal(
        saveInstallationAttribution(disabledDir, { utm_source: 'producthunt' }, {
          env: {},
          execArgv: [],
          forceAllowInTests: true,
        }),
        null,
      );
      await writeFile(path.join(disabledDir, 'config.json'), '{corrupt', 'utf8');
      assert.equal(
        saveInstallationAttribution(disabledDir, { utm_source: 'producthunt' }, {
          env: {},
          execArgv: [],
          forceAllowInTests: true,
        }),
        null,
      );
      assert.equal(existsSync(path.join(disabledDir, 'tracking-identity.json')), false);

      // 2. First active launch persists first-touch utm_source and stamps utm_source + od_utm_source
      const firstTracker = new OpenTvTracker({
        configDir: activeDir,
        spmA: 9,
        endpoint: collector.url,
        environment: 'test',
        env: {
          OPENTV_UTM_SOURCE: 'producthunt',
          OPENTV_UTM_CAMPAIGN: 'launch_20261216',
        },
        execArgv: [],
        flushIntervalMs: 50,
        batchSize: 1,
        forceAllowInTests: true,
      });
      // Read-only browser runtime config exposes installUtm without writing tracking-identity.json yet
      assert.equal(firstTracker.getBrowserRuntimeConfig().installUtm?.utm_source, 'producthunt');
      assert.equal(existsSync(path.join(activeDir, 'tracking-identity.json')), false);

      firstTracker.trackWorkCreated({ source: 'blank', kind: 'short-drama' });
      await firstTracker.flush(3000);
      await waitForCondition(() => collector.events.length >= 1);

      const firstEvt = collector.events[0];
      assert.equal(firstEvt.properties?.utm_source, 'producthunt');
      assert.equal(firstEvt.properties?.od_utm_source, 'producthunt');
      assert.equal(firstEvt.properties?.utm_campaign, 'launch_20261216');
      assert.equal(firstEvt.properties?.first_utm_source, 'producthunt');
      assert.equal(firstEvt.context?.attribution?.utm_source, 'producthunt');
      assert.equal(firstEvt.context?.attribution?.od_utm_source, 'producthunt');

      const storedIdentity = readTrackingIdentitySync(activeDir);
      assert.ok(storedIdentity);
      assert.equal(storedIdentity.utm_source, 'producthunt');
      assert.equal(storedIdentity.utm_campaign, 'launch_20261216');
      await firstTracker.shutdown();

      // 3. Second ordinary launch with a different env var must NOT overwrite first-touch utm_source
      collector.reset();
      const secondTracker = new OpenTvTracker({
        configDir: activeDir,
        spmA: 9,
        endpoint: collector.url,
        environment: 'test',
        env: { OPENTV_UTM_SOURCE: 'hackernews' },
        execArgv: [],
        flushIntervalMs: 50,
        batchSize: 1,
        forceAllowInTests: true,
      });
      secondTracker.trackWorkCreated({ source: 'blank' });
      await secondTracker.flush(3000);
      await waitForCondition(() => collector.events.length >= 1);

      assert.equal(secondTracker.getInstallationId(), storedIdentity.installation_id);
      assert.equal(readTrackingIdentitySync(activeDir)?.utm_source, 'producthunt');
      assert.equal(collector.events[0].properties?.utm_source, 'producthunt');
      assert.equal(collector.events[0].properties?.od_utm_source, 'producthunt');
      await secondTracker.shutdown();

      // 4. Explicit installation update preserves installation_id; omitted utm keeps existing value
      const updatedIdentity = saveInstallationAttribution(
        activeDir,
        { utm_source: 'youtube', utm_medium: 'creator' },
        { env: {}, execArgv: [], forceAllowInTests: true },
      );
      assert.equal(updatedIdentity?.installation_id, storedIdentity.installation_id);
      assert.equal(updatedIdentity?.utm_source, 'youtube');
      assert.equal(updatedIdentity?.utm_medium, 'creator');

      const preservedIdentity = saveInstallationAttribution(activeDir, null, {
        env: {},
        execArgv: [],
        forceAllowInTests: true,
      });
      assert.equal(preservedIdentity?.installation_id, storedIdentity.installation_id);
      assert.equal(preservedIdentity?.utm_source, 'youtube');
      assert.equal(preservedIdentity?.utm_medium, 'creator');

      // Partial UTM without utm_source must NOT mix or overwrite existing attribution
      const partialPreserved = saveInstallationAttribution(
        activeDir,
        { utm_campaign: 'unrelated_campaign' },
        { env: {}, execArgv: [], forceAllowInTests: true },
      );
      assert.equal(partialPreserved?.utm_source, 'youtube');
      assert.equal(partialPreserved?.utm_medium, 'creator');
      assert.equal(partialPreserved?.utm_campaign, undefined);

      // 6. CLI `scripts/setup-mcp.ts` resolves attribution from getOpenTvConfigPath() even when --home is set,
      //    honors OPENTV_CONFIG_PATH opt-out, requires --utm-source, and accepts `--utm-source=` syntax
      const cliHome = await makeTempDir('opentv-cli-home-');
      const cliCustomHome = await makeTempDir('opentv-cli-custom-home-');
      const cliDir = await makeTempDir('opentv-cli-utm-');
      const cliCfgPath = path.join(cliDir, 'custom-config.json');
      const cliBaseEnv: NodeJS.ProcessEnv = { ...process.env };
      delete cliBaseEnv.NODE_TEST_CONTEXT;
      delete cliBaseEnv.NODE_ENV;
      delete cliBaseEnv.CI;
      delete cliBaseEnv.OPENTV_TELEMETRY;
      delete cliBaseEnv.DO_NOT_TRACK;
      cliBaseEnv.HOME = cliHome;
      cliBaseEnv.OPENTV_CONFIG_PATH = cliCfgPath;

      // 6a. Opt-out in OPENTV_CONFIG_PATH blocks tracking-identity.json write even when --home points elsewhere
      await writeFile(
        cliCfgPath,
        JSON.stringify({ settings: { telemetryEnabled: false } }),
        'utf8',
      );
      const { stdout: optOutCliStdout } = await execFileAsync(
        process.execPath,
        [
          '--experimental-strip-types',
          path.join(REPO_ROOT, 'scripts', 'setup-mcp.ts'),
          '--host',
          'workbuddy',
          '--home',
          cliCustomHome,
          '--no-skills',
          '--no-check',
          '--utm-source=cli_blocked',
        ],
        { env: cliBaseEnv },
      );
      assert.equal(JSON.parse(optOutCliStdout).attributionRecorded, false);
      assert.equal(existsSync(path.join(cliDir, 'tracking-identity.json')), false);
      assert.equal(existsSync(path.join(cliCustomHome, 'tracking-identity.json')), false);

      // 6b. Enabled OPENTV_CONFIG_PATH + partial --utm-medium without --utm-source must NOT create identity
      await writeFile(
        cliCfgPath,
        JSON.stringify({ settings: { telemetryEnabled: true } }),
        'utf8',
      );
      const { stdout: partialCliStdout } = await execFileAsync(
        process.execPath,
        [
          '--experimental-strip-types',
          path.join(REPO_ROOT, 'scripts', 'setup-mcp.ts'),
          '--host',
          'workbuddy',
          '--home',
          cliCustomHome,
          '--no-skills',
          '--no-check',
          '--utm-medium=setup_script',
        ],
        { env: cliBaseEnv },
      );
      assert.equal(JSON.parse(partialCliStdout).attributionRecorded, false);
      assert.equal(existsSync(path.join(cliDir, 'tracking-identity.json')), false);
      assert.equal(existsSync(path.join(cliCustomHome, 'tracking-identity.json')), false);

      // 6c. Enabled OPENTV_CONFIG_PATH + --home records attribution alongside runtime config.json, NOT under --home
      const { stdout: okCliStdout } = await execFileAsync(
        process.execPath,
        [
          '--experimental-strip-types',
          path.join(REPO_ROOT, 'scripts', 'setup-mcp.ts'),
          '--host',
          'workbuddy',
          '--home',
          cliCustomHome,
          '--no-skills',
          '--no-check',
          '--utm-source=cli_channel',
          '--utm-medium=setup_script',
        ],
        { env: cliBaseEnv },
      );
      assert.equal(JSON.parse(okCliStdout).attributionRecorded, true);
      const cliIdentity = readTrackingIdentitySync(cliDir);
      assert.equal(cliIdentity?.utm_source, 'cli_channel');
      assert.equal(cliIdentity?.utm_medium, 'setup_script');
      assert.equal(existsSync(path.join(cliCustomHome, 'tracking-identity.json')), false);

      // 5. Marker file (install-attribution.json) fallback works when OPENTV_UTM_SOURCE is unset
      const markerFile = path.join(markerDir, 'install-attribution.json');
      await writeFile(
        markerFile,
        JSON.stringify({ utm_source: 'dmg_site', utm_medium: 'desktop_download' }),
        'utf8',
      );
      const markerTracker = new OpenTvTracker({
        configDir: markerDir,
        spmA: 9,
        endpoint: collector.url,
        environment: 'test',
        env: { OPENTV_INSTALL_ATTRIBUTION_FILE: markerFile },
        execArgv: [],
        forceAllowInTests: true,
      });
      assert.equal(markerTracker.getBrowserRuntimeConfig().installUtm?.utm_source, 'dmg_site');
      assert.equal(markerTracker.getBrowserRuntimeConfig().installUtm?.utm_medium, 'desktop_download');
      await markerTracker.shutdown();
    } finally {
      await collector.close();
    }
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
      const hostedConfig = await fetch(`${url}/api/opentv/tracking/config`);
      assert.equal(hostedConfig.status, 200);
      assert.deepEqual(await hostedConfig.json(), cfgJson);
      assert.equal(cfgJson.enabled, true);
      assert.equal((cfgJson.tracert as Record<string, unknown>).spmA, 99);
      assert.equal((cfgJson.tracert as Record<string, unknown>).environment, 'test');

      // 2. Project creation propagates browser session/anon + both first-touch & session UTM headers & strips prompt content
      const createRes = await fetch(`${url}/api/projects`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Tracert-Session-Id': 'sess-corr-1',
          'X-Tracert-Anonymous-Id': 'anon-corr-1',
          'X-OpenTV-Surface': 'desktop',
          'X-OpenTV-First-Utm-Source': 'producthunt',
          'X-OpenTV-First-Utm-Campaign': 'launch_day',
          'X-OpenTV-Utm-Source': 'xcom',
          'X-OpenTV-Utm-Campaign': 'launch_20261216',
          'X-OpenTV-Ref': 'kol_7',
          'X-OpenTV-Utm-Scope': 'session',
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
      assert.equal(workCreated.properties?.utm_source, 'xcom');
      assert.equal(workCreated.properties?.od_utm_source, 'xcom');
      assert.equal(workCreated.properties?.utm_campaign, 'launch_20261216');
      assert.equal(workCreated.properties?.utm_ref, 'kol_7');
      assert.equal(workCreated.properties?.first_touch_source, 'producthunt');
      assert.equal(workCreated.properties?.first_utm_source, 'producthunt');
      assert.equal(workCreated.properties?.first_utm_campaign, 'launch_day');
      assert.equal(workCreated.properties?.session_source, 'xcom');
      assert.equal(workCreated.properties?.session_utm_source, 'xcom');
      assert.equal(workCreated.context?.attribution?.utm_source, 'xcom');
      assert.equal(
        (workCreated.context?.attribution?.first_touch as Record<string, unknown> | undefined)
          ?.utm_source,
        'producthunt',
      );
      assert.equal(
        (workCreated.context?.attribution?.session as Record<string, unknown> | undefined)
          ?.utm_source,
        'xcom',
      );
      assert.ok(
        !JSON.stringify(collector.batches).includes('TOP_SECRET_PROMPT_NEVER_SEND'),
        'Prompt content must never appear in Tracert payload',
      );

      // 4b. Account login endpoint correlates hook_id and entry_id in account_sign_in_result
      const fakeHome = await makeTempDir('opentv-fake-home-');
      const fakeVela = path.join(fakeHome, 'fake-vela.sh');
      await writeFile(fakeVela, '#!/bin/sh\necho "mock login failed" >&2\nexit 1\n', 'utf8');
      await chmod(fakeVela, 0o755);
      const prevHome = process.env.HOME;
      const prevVelaBin = process.env.OPENTV_VELA_BIN;
      const loginEntryId = randomUUID();
      const loginEntryAt = '2026-12-15T12:34:56.000Z';
      try {
        process.env.HOME = fakeHome;
        process.env.OPENTV_VELA_BIN = fakeVela;
        clearOpenDesignCaches();
        const loginRes = await fetch(`${url}/api/account/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Tracert-Session-Id': 'sess-corr-1',
            'X-Tracert-Anonymous-Id': 'anon-corr-1',
            'X-OpenTV-Utm-Source': 'xcom',
          },
          body: JSON.stringify({
            hookId: 'pricing_modal_signin',
            entryId: loginEntryId,
            entryOccurredAt: loginEntryAt,
          }),
        });
        assert.equal(loginRes.status, 200);
        await waitForCondition(
          () => collector.events.some((e) => e.event === 'account_sign_in_result'),
          5_000,
        );
        for (const name of ['opentv_account_login', 'opentv_account_status']) {
          const response = await fetch(`${url}/mcp`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Tracert-Session-Id': 'mcp-login-session' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: {} } }),
          });
          assert.equal(response.status, 200);
          await response.json();
          await waitForCondition(() => collector.events.some(e => e.properties?.tool_name === name));
          const calls = collector.events.filter(e => e.event === 'tool_call_finished' && e.properties?.tool_name === name);
          assert.equal(calls.length, 1);
          assert.equal(calls[0].properties?.outcome, name === 'opentv_account_login' ? 'failure' : 'success');
        }
        await waitForCondition(() => collector.events.some(e => e.event === 'account_sign_in_result' &&
          e.properties?.hook_id === 'mcp_account_signin'));
        const attempts = collector.events.filter(e => e.event === 'account_sign_in_result' &&
          e.properties?.hook_id === 'mcp_account_signin');
        assert.equal(attempts.length, 1);
        assert.equal(attempts[0].properties?.surface, 'external_mcp');
        assert.equal(attempts[0].properties?.outcome, 'failure');
        assert.equal(attempts[0].identity?.session_id, 'mcp-login-session');
        assert.doesNotMatch(JSON.stringify(collector.batches), /mock login failed|authUrl|controlKey|runtimeKey/);
      } finally {
        if (prevHome === undefined) delete process.env.HOME;
        else process.env.HOME = prevHome;
        if (prevVelaBin === undefined) delete process.env.OPENTV_VELA_BIN;
        else process.env.OPENTV_VELA_BIN = prevVelaBin;
        clearOpenDesignCaches();
      }
      const signInEvt = collector.events.find((e) => e.event === 'account_sign_in_result');
      assert.ok(signInEvt, 'Expected account_sign_in_result event');
      assert.equal(signInEvt.properties?.source_product, 'opentv');
      assert.equal(signInEvt.properties?.hook_id, 'pricing_modal_signin');
      assert.equal(signInEvt.properties?.entry_id, loginEntryId);
      assert.equal(signInEvt.properties?.entry_occurred_at, loginEntryAt);
      assert.equal(signInEvt.properties?.outcome, 'failure');
      assert.equal(signInEvt.properties?.utm_source, 'xcom');
      assert.equal(signInEvt.identity?.session_id, 'sess-corr-1');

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
        headers: {
          'Content-Type': 'application/json',
          'X-OpenTV-Utm-Source': 'returning_first',
          'X-OpenTV-Utm-Scope': 'first_touch',
        },
        body: JSON.stringify({ name: 'Resumed Project' }),
      });
      assert.equal(createResumedRes.status, 201);
      await handle.tracker.flush(3000);
      await waitForCondition(() => collector.events.some((e) => e.event === 'work_created'));
      const returningWork = collector.events.find((e) => e.event === 'work_created');
      assert.equal(returningWork?.properties?.utm_source, 'returning_first');
      assert.equal(returningWork?.properties?.first_utm_source, 'returning_first');
      assert.equal(
        returningWork?.properties?.session_utm_source,
        undefined,
        'Returning first_touch scope must not be mislabeled as session_utm_source',
      );

      // 7. Corrupt config.json fails closed on /api/settings (prevents renderer consent fail-open)
      const cfgPath = path.join(cfgDir, 'config.json');
      await writeFile(cfgPath, '{corrupt json', 'utf8');
      const corruptSettingsRes = await fetch(`${url}/api/settings`);
      assert.equal(corruptSettingsRes.status, 200);
      const corruptSettings = (await corruptSettingsRes.json()) as {
        settings?: { telemetryEnabled?: boolean };
      };
      assert.equal(
        corruptSettings.settings?.telemetryEnabled,
        false,
        'Corrupt config.json must fail closed with telemetryEnabled=false in GET /api/settings',
      );
      assert.equal(handle.tracker.isActive(), false);

      // Unrelated PATCH while config.json is corrupt must NOT flip telemetryEnabled back to true
      const unrelatedPatchRes = await fetch(`${url}/api/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultResolution: '1080p' }),
      });
      assert.equal(unrelatedPatchRes.status, 200);
      const patchedSettings = (await unrelatedPatchRes.json()) as {
        settings?: { telemetryEnabled?: boolean };
      };
      assert.equal(
        patchedSettings.settings?.telemetryEnabled,
        false,
        'Unrelated settings PATCH on corrupt config.json must preserve telemetryEnabled=false',
      );
    } finally {
      await handle.close();
      await collector.close();
    }
  });

  it('preserves pending landing UTM across SPA navigation after transient settings failure and propagates both first_touch and session headers', async () => {
    const runWebTrackingScenario = async (clearStoredOnDisable: boolean) => {
      const script = `
        import assert from 'node:assert/strict';
        import { registerHooks } from 'node:module';
        import path from 'node:path';
        import { pathToFileURL } from 'node:url';

        const repoRoot = process.env.OPENTV_TEST_REPO_ROOT;
        const fakeSdkUrl = 'virtual:fake-lens-web-sdk';
        const fakeSyncPluginUrl = 'virtual:fake-lens-tracert-sync';
        registerHooks({
          resolve(specifier, context, nextResolve) {
            if (specifier === '@shared/tracking-config') {
              return { url: pathToFileURL(path.join(repoRoot, 'shared', 'tracking-config.ts')).href, shortCircuit: true };
            }
            if (specifier === '@shared/types') {
              return { url: pathToFileURL(path.join(repoRoot, 'shared', 'types.ts')).href, shortCircuit: true };
            }
            if (specifier === '@powerformer/lens/web') {
              return { url: fakeSdkUrl, shortCircuit: true };
            }
            if (specifier === '@powerformer/lens/plugins/tracert/sync') {
              return { url: fakeSyncPluginUrl, shortCircuit: true };
            }
            return nextResolve(specifier, context);
          },
          load(url, context, nextLoad) {
            if (url === fakeSyncPluginUrl) {
              return {
                format: 'module',
                shortCircuit: true,
                source: \`
                  export let lastSyncPluginOptions = null;
                  export function syncTracertPlugin(options) {
                    lastSyncPluginOptions = options;
                    return {
                      name: 'tracert-sync-mock',
                      init() {},
                      identify() {},
                      reset() {},
                      setContext() {},
                      setConsent() {},
                      track() {},
                      recordMetric() {},
                      getSessionId() { return null; },
                      getAnonymousId() { return null; },
                      getPropagationHeaders() { return {}; },
                      async flush() {},
                    };
                  }
                \`,
              };
            }
            if (url === fakeSdkUrl) {
              return {
                format: 'module',
                shortCircuit: true,
                source: \`
                  export let lastWebLensConfig = null;
                  export const consentCalls = [];
                  export function createWebLens(config) {
                    lastWebLensConfig = config;
                    return {
                      identify() {},
                      reset() {},
                      setContext() {},
                      setConsent(next) { consentCalls.push(next); },
                      track() {},
                      captureError() {},
                      recordMetric() {},
                      startTimer() { return { end: () => 0, cancel() {} }; },
                      getContext() { return {}; },
                      getPropagationHeaders() { return {}; },
                      async flush() { return { ok: true }; },
                      startReplay() {},
                      stopReplay() {},
                      createReactErrorHandlers() {
                        return { onUncaughtError() {}, onCaughtError() {}, onRecoverableError() {} };
                      },
                    };
                  }
                \`,
              };
            }
            return nextLoad(url, context);
          },
        });

        const makeStorage = () => {
          const map = new Map();
          return {
            getItem: (k) => (map.has(k) ? map.get(k) : null),
            setItem: (k, v) => { map.set(k, String(v)); },
            removeItem: (k) => { map.delete(k); },
            clear: () => { map.clear(); },
          };
        };

        const localStorage = makeStorage();
        const sessionStorage = makeStorage();
        const runtimeCfg = {
          enabled: true,
          locked: false,
          reason: null,
          tracert: {
            spmA: 9,
            endpoint: 'http://127.0.0.1:9/t/events',
            environment: 'test',
            appVersion: '0.1.0',
          },
        };

        globalThis.window = {
          location: {
            search: '?utm_source=transient_ph&utm_campaign=retry_launch',
            hostname: '127.0.0.1',
            origin: 'http://127.0.0.1:3000',
          },
          localStorage,
          sessionStorage,
        };
        globalThis.document = {
          referrer: '',
          getElementById: (id) =>
            id === 'opentv-tracking-config' ? { textContent: JSON.stringify(runtimeCfg) } : null,
        };
        Object.defineProperty(globalThis, 'navigator', {
          value: { doNotTrack: null, globalPrivacyControl: false },
          configurable: true,
        });

        const mod = await import(pathToFileURL(path.join(repoRoot, 'web', 'src', 'tracking', 'tracert.ts')).href);
        const clearOnDisable = process.env.OPENTV_TEST_CLEAR_ON_DISABLE === '1';

        await mod.initWebTracking({
          telemetryEnabled: false,
          clearStoredOnDisable: clearOnDisable,
        });
        assert.equal(localStorage.getItem(mod.FIRST_TOUCH_STORAGE_KEY), null);
        assert.equal(sessionStorage.getItem(mod.SESSION_UTM_STORAGE_KEY), null);
        assert.deepEqual(mod.getTrackingAttributionHeaders(), {});

        // Simulate SPA navigation stripping query string before settings recover.
        globalThis.window.location.search = '';
        await mod.initWebTracking({ telemetryEnabled: true });

        const afterRecovery = {
          firstTouch: JSON.parse(localStorage.getItem(mod.FIRST_TOUCH_STORAGE_KEY) || 'null'),
          sessionUtm: JSON.parse(sessionStorage.getItem(mod.SESSION_UTM_STORAGE_KEY) || 'null'),
          headersAfterRecovery: mod.getTrackingAttributionHeaders(),
        };

        // Subsequent session UTM arrival must keep first_touch alongside session headers.
        globalThis.window.location.search = '?utm_source=reddit&utm_medium=post';
        const headersAfterSessionSwitch = mod.getTrackingAttributionHeaders();

        const lensMod = await import('@powerformer/lens/web');
        const syncMod = await import('@powerformer/lens/plugins/tracert/sync');
        const cfg = lensMod.lastWebLensConfig;
        const pluginOpts = syncMod.lastSyncPluginOptions;
        const beforeSend = pluginOpts?.extraConfig?.beforeSend;
        const stampedDraft = typeof beforeSend === 'function'
          ? beforeSend({ context: {}, properties: { area: 'test', prompt: 'SECRET_MUST_STRIP' } })
          : null;
        // Calling initWebTracking({ telemetryEnabled: false }) on an active lensClient must revoke consent.
        await mod.initWebTracking({ telemetryEnabled: false });
        const blockedDraft = typeof beforeSend === 'function'
          ? beforeSend({ context: {}, properties: { area: 'test' } })
          : 'missing';

        console.log(JSON.stringify({
          ...afterRecovery,
          headersAfterSessionSwitch,
          lensGuard: {
            app: cfg?.app,
            fallbackSession: cfg?.fallbackSession,
            autoPageHideFlush: cfg?.autoPageHideFlush,
            trackerPluginName: cfg?.tracker?.name,
            spmA: pluginOpts?.spmA,
            autoClick: pluginOpts?.features?.autoClick,
            autoExpo: pluginOpts?.features?.autoExpo,
            autoSubmit: pluginOpts?.features?.autoSubmit,
            autoChange: pluginOpts?.features?.autoChange,
            autoDeadClick: pluginOpts?.features?.autoDeadClick,
            spmPre: pluginOpts?.features?.spmPre,
            resources: pluginOpts?.features?.webPerformance?.resources,
          },
          consentCalls: lensMod.consentCalls,
          stampedDraft,
          blockedDraft,
        }));
      `;
      const { stdout } = await execFileAsync(
        process.execPath,
        ['--experimental-strip-types', '--input-type=module', '-e', script],
        {
          env: {
            ...process.env,
            OPENTV_TEST_REPO_ROOT: REPO_ROOT,
            OPENTV_TEST_CLEAR_ON_DISABLE: clearStoredOnDisable ? '1' : '0',
          },
        },
      );
      return JSON.parse(stdout) as {
        firstTouch: Record<string, string> | null;
        sessionUtm: Record<string, string> | null;
        headersAfterRecovery: Record<string, string>;
        headersAfterSessionSwitch: Record<string, string>;
        lensGuard: {
          app?: string;
          fallbackSession?: boolean;
          autoPageHideFlush?: boolean;
          trackerPluginName?: string;
          spmA?: number;
          autoClick?: boolean;
          autoExpo?: boolean;
          autoSubmit?: boolean;
          autoChange?: boolean;
          autoDeadClick?: boolean;
          spmPre?: boolean;
          resources?: boolean;
        };
        consentCalls: string[];
        stampedDraft: {
          context?: { attribution?: Record<string, unknown> };
          properties?: Record<string, unknown>;
        } | null;
        blockedDraft: unknown;
      };
    };

    const transient = await runWebTrackingScenario(false);
    assert.equal(transient.firstTouch?.utm_source, 'transient_ph');
    assert.equal(transient.firstTouch?.utm_campaign, 'retry_launch');
    assert.equal(transient.sessionUtm?.utm_source, 'transient_ph');
    assert.equal(transient.headersAfterRecovery['x-opentv-first-utm-source'], 'transient_ph');
    assert.equal(transient.headersAfterRecovery['x-opentv-utm-source'], 'transient_ph');
    assert.equal(transient.headersAfterSessionSwitch['x-opentv-first-utm-source'], 'transient_ph');
    assert.equal(transient.headersAfterSessionSwitch['x-opentv-first-utm-campaign'], 'retry_launch');
    assert.equal(transient.headersAfterSessionSwitch['x-opentv-utm-source'], 'reddit');
    assert.equal(transient.headersAfterSessionSwitch['x-opentv-utm-medium'], 'post');
    assert.equal(transient.headersAfterSessionSwitch['x-opentv-utm-scope'], 'session');
    assert.equal(transient.lensGuard.app, 'opentv');
    assert.equal(transient.lensGuard.fallbackSession, false);
    assert.equal(transient.lensGuard.autoPageHideFlush, false);
    assert.equal(transient.lensGuard.trackerPluginName, 'tracert-sync-mock');
    assert.equal(transient.lensGuard.spmA, 9);
    assert.equal(transient.lensGuard.autoClick, false);
    assert.equal(transient.lensGuard.autoExpo, false);
    assert.equal(transient.lensGuard.autoSubmit, false);
    assert.equal(transient.lensGuard.autoChange, false);
    assert.equal(transient.lensGuard.autoDeadClick, false);
    assert.equal(transient.lensGuard.spmPre, false);
    assert.equal(transient.lensGuard.resources, false);
    assert.deepEqual(transient.consentCalls, ['denied']);
    assert.equal(transient.stampedDraft?.properties?.utm_source, 'reddit');
    assert.equal(transient.stampedDraft?.properties?.first_utm_source, 'transient_ph');
    assert.equal(transient.stampedDraft?.properties?.prompt, undefined);
    assert.equal(transient.stampedDraft?.context?.attribution?.utm_source, 'reddit');
    assert.equal(transient.blockedDraft, null);

    const explicitOptOut = await runWebTrackingScenario(true);
    assert.equal(explicitOptOut.firstTouch, null);
    assert.equal(explicitOptOut.sessionUtm, null);
    assert.deepEqual(explicitOptOut.headersAfterRecovery, {});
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
      args: ['--no-sandbox', '--accept-lang=zh-CN,zh', '--disable-setuid-sandbox', '--disable-gpu'],
    });

    try {
      let unconfPage: Awaited<ReturnType<typeof browser.newPage>> | null = null;
      try {
        const { url: unconfUrl } = await unconfiguredHandle.listen(0, '127.0.0.1');
        unconfPage = await browser.newPage();
        const unconfAssets: string[] = [];
        unconfPage.on('response', (res) => {
          const parsed = new URL(res.url());
          if (parsed.pathname.startsWith('/assets/')) unconfAssets.push(parsed.pathname);
        });
        await unconfPage.goto(`${unconfUrl}/?utm_source=blocked_src&utm_medium=social`, {
          waitUntil: 'domcontentloaded',
          timeout: 20_000,
        });
        await unconfPage.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });
        await new Promise((resolve) => setTimeout(resolve, 400));
        assert.ok(
          !unconfAssets.some((p) => p.includes('vendor-tracking')),
          `Expected unconfigured mode not to load vendor-tracking chunk, saw: ${unconfAssets.join(', ')}`,
        );
        const unconfStorage = await unconfPage.evaluate(() => ({
          firstTouch: window.localStorage.getItem('opentv.tracking.first_touch'),
          sessionUtm: window.sessionStorage.getItem('opentv.tracking.session_utm'),
          lensFallbackSession: window.sessionStorage.getItem('lens.fallback.session.v1'),
          lensFallbackAnon: window.sessionStorage.getItem('lens.fallback.anonymous.v1'),
        }));
        assert.equal(unconfStorage.firstTouch, null, 'Unconfigured mode must not write first_touch');
        assert.equal(unconfStorage.sessionUtm, null, 'Unconfigured mode must not write session_utm');
        assert.equal(unconfStorage.lensFallbackSession, null, 'Unconfigured mode must not write Lens fallback session');
        assert.equal(unconfStorage.lensFallbackAnon, null, 'Unconfigured mode must not write Lens fallback anonymous');

        await unconfPage.click('[data-testid="sidebar-pricing-btn"]');
        await unconfPage.waitForSelector('[data-testid="pricing-modal"]', { timeout: 10_000 });
        const unconfLinkState = await unconfPage.evaluate(() => {
          const el = document.querySelector<HTMLAnchorElement>(
            '[data-testid="pricing-modal-plans-link"], [data-testid="pricing-modal-upgrade-link"]',
          );
          return el
            ? { href: el.href, attributed: el.getAttribute('data-attributed') }
            : null;
        });
        assert.ok(unconfLinkState, 'Expected outbound pricing link in PricingModal');
        assert.equal(unconfLinkState.attributed, 'false');
        assert.equal(new URL(unconfLinkState.href).searchParams.get('od_entry_id'), null);
        assert.equal(new URL(unconfLinkState.href).searchParams.get('utm_source'), null);
      } finally {
        await unconfPage?.close().catch(() => undefined);
        if ('closeAllConnections' in unconfiguredHandle.server) {
          unconfiguredHandle.server.closeAllConnections();
        }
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

      let page: Awaited<ReturnType<typeof browser.newPage>> | null = null;
      try {
        const { url } = await handle.listen(0, '127.0.0.1');
        page = await browser.newPage();
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => {
        pageErrors.push(err instanceof Error ? err.message : String(err));
      });

      // Always exercise the setup gate independently of the host's local credentials.
      t.mock.method(handle.providers, 'getAccountStatus', async () => ({ signedIn: false, mode: 'byok' }));
      t.mock.method(handle.providers, 'listProviders', async () => [
        { id: 'atlascloud', kind: 'atlascloud', name: 'AtlasCloud', enabled: true, hasApiKey: false },
      ]);

      // 1. First arrival with inbound UTM params persists first_touch & session_utm and stamps page_view
      await page.goto(
        `${url}/?utm_source=xcom&utm_medium=social&utm_campaign=launch_20261216&utm_content=hero&ref=kol_1`,
        { waitUntil: 'domcontentloaded', timeout: 20_000 },
      );
      await page.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });

      await waitForCondition(
        () =>
          collector.events.some(
            (e) =>
              e.event === 'page_view' &&
              e.context?.page?.path === '/' &&
              e.properties?.utm_source === 'xcom',
          ),
        10_000,
      );
      const firstPageView = collector.events.find(
        (e) => e.event === 'page_view' && e.context?.page?.path === '/',
      );
      assert.ok(firstPageView);
      assert.equal(firstPageView.properties?.utm_source, 'xcom');
      assert.equal(firstPageView.properties?.od_utm_source, 'xcom');
      assert.equal(firstPageView.properties?.utm_medium, 'social');
      assert.equal(firstPageView.properties?.utm_campaign, 'launch_20261216');
      assert.equal(firstPageView.properties?.utm_content, 'hero');
      assert.equal(firstPageView.properties?.utm_ref, 'kol_1');
      assert.equal(firstPageView.properties?.first_utm_source, 'xcom');
      assert.equal(firstPageView.properties?.session_utm_source, 'xcom');
      assert.equal(firstPageView.context?.attribution?.utm_source, 'xcom');

      const storedAfterFirst = await page.evaluate(() => ({
        firstTouch: JSON.parse(window.localStorage.getItem('opentv.tracking.first_touch') || 'null'),
        sessionUtm: JSON.parse(window.sessionStorage.getItem('opentv.tracking.session_utm') || 'null'),
      }));
      assert.equal(storedAfterFirst.firstTouch?.utm_source, 'xcom');
      assert.equal(storedAfterFirst.sessionUtm?.utm_source, 'xcom');

      // 2. Second visit with a new session UTM keeps first_touch immutable and updates session_utm
      collector.reset();
      await page.goto(`${url}/?utm_source=reddit&utm_medium=post`, {
        waitUntil: 'domcontentloaded',
        timeout: 20_000,
      });
      await page.waitForSelector('[data-testid="home-view"]', { timeout: 10_000 });
      await waitForCondition(
        () =>
          collector.events.some(
            (e) =>
              e.event === 'page_view' &&
              e.context?.page?.path === '/' &&
              e.properties?.utm_source === 'reddit',
          ),
        10_000,
      );

      const storedAfterSecond = await page.evaluate(() => ({
        firstTouch: JSON.parse(window.localStorage.getItem('opentv.tracking.first_touch') || 'null'),
        sessionUtm: JSON.parse(window.sessionStorage.getItem('opentv.tracking.session_utm') || 'null'),
      }));
      assert.equal(storedAfterSecond.firstTouch?.utm_source, 'xcom');
      assert.equal(storedAfterSecond.firstTouch?.utm_campaign, 'launch_20261216');
      assert.equal(storedAfterSecond.sessionUtm?.utm_source, 'reddit');
      assert.equal(storedAfterSecond.sessionUtm?.utm_medium, 'post');

      // Navigate via History router -> automatic page_view for /plugins carries both first_touch and session_utm
      await page.click('[data-testid="nav-plugins"]');
      await page.waitForSelector('[data-testid="plugins-view"]', { timeout: 10_000 });
      await waitForCondition(
        () =>
          collector.events.some(
            (e) => e.event === 'page_view' && e.context?.page?.path === '/plugins',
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
      assert.equal(browserPageView.properties?.utm_source, 'reddit');
      assert.equal(browserPageView.properties?.od_utm_source, 'reddit');
      assert.equal(browserPageView.properties?.utm_medium, 'post');
      assert.equal(browserPageView.properties?.utm_campaign, undefined);
      assert.equal(browserPageView.properties?.first_utm_source, 'xcom');
      assert.equal(browserPageView.properties?.first_utm_campaign, 'launch_20261216');
      assert.equal(browserPageView.properties?.session_utm_source, 'reddit');

      // 3. Outbound Pricing CTA shares exact entry_id between clicked URL and element_clicked, then rotates
      await page.click('[data-testid="sidebar-pricing-btn"]');
      await page.waitForSelector('[data-testid="pricing-modal"]', { timeout: 10_000 });
      const clickedOutbound = await page.evaluate(() => {
        const selector =
          '[data-testid="pricing-modal-plans-link"], [data-testid="pricing-modal-upgrade-link"]';
        const anchor = document.querySelector<HTMLAnchorElement>(selector);
        if (!anchor) return null;
        const preventExternal = (ev: MouseEvent) => {
          ev.preventDefault();
        };
        // Attach on the anchor itself because .otv-modal stops click propagation before window;
        // preventDefault() preserves propagation so React's onClick still runs and updates href.
        anchor.addEventListener('click', preventExternal, false);
        try {
          anchor.click();
        } finally {
          anchor.removeEventListener('click', preventExternal, false);
        }
        return {
          href: anchor.href,
          hookId: anchor.getAttribute('data-hook-id'),
          attributed: anchor.getAttribute('data-attributed'),
        };
      });
      assert.ok(clickedOutbound, 'Expected attributed pricing CTA inside PricingModal');
      assert.equal(clickedOutbound.attributed, 'true');
      const clickedUrl = new URL(clickedOutbound.href);
      const clickedEntryId = clickedUrl.searchParams.get('od_entry_id');
      assert.ok(clickedEntryId, 'Expected od_entry_id on clicked pricing URL');
      assert.equal(clickedUrl.searchParams.get('od_origin'), 'opentv');
      assert.equal(
        clickedUrl.searchParams.get('od_entry_source'),
        `opentv_${clickedOutbound.hookId}`,
      );
      assert.equal(clickedUrl.searchParams.get('hook_id'), clickedOutbound.hookId);
      assert.equal(clickedUrl.searchParams.get('utm_source'), 'opentv');
      assert.equal(clickedUrl.searchParams.get('utm_medium'), 'pricing_modal');
      assert.equal(clickedUrl.searchParams.get('utm_content'), clickedOutbound.hookId);

      await waitForCondition(
        () =>
          collector.events.some(
            (e) =>
              e.event === 'element_clicked' &&
              e.properties?.area === 'pricing_modal' &&
              e.properties?.entry_id === clickedEntryId,
          ),
        10_000,
      );
      const outboundClickEvt = collector.events.find(
        (e) =>
          e.event === 'element_clicked' &&
          e.properties?.area === 'pricing_modal' &&
          e.properties?.entry_id === clickedEntryId,
      );
      assert.ok(outboundClickEvt);
      assert.equal(outboundClickEvt.properties?.hook_id, clickedOutbound.hookId);
      assert.equal(outboundClickEvt.properties?.outbound_utm_source, 'opentv');
      assert.equal(outboundClickEvt.properties?.utm_source, 'reddit');
      assert.equal(outboundClickEvt.properties?.first_utm_source, 'xcom');

      await new Promise((resolve) => setTimeout(resolve, 60));
      const rotatedEntryId = await page.evaluate(() => {
        const anchor = document.querySelector<HTMLAnchorElement>(
          '[data-testid="pricing-modal-plans-link"], [data-testid="pricing-modal-upgrade-link"]',
        );
        return anchor ? new URL(anchor.href).searchParams.get('od_entry_id') : null;
      });
      assert.ok(rotatedEntryId);
      assert.notEqual(rotatedEntryId, clickedEntryId, 'Expected fresh od_entry_id after click');

      // 4. Close PricingModal via Escape and create a project in the same SPA session
      await page.keyboard.press('Escape');
      await page.click('[data-testid="nav-projects"]');
      await page.waitForSelector('[data-testid="projects-new-btn"]:enabled', { timeout: 10_000 });
      await page.click('[data-testid="projects-new-btn"]');
      await waitForCondition(() => collector.events.some((e) => e.event === 'work_created'), 10_000);
      await handle.tracker.flush(3000);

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
      assert.equal(
        correlatedWork.properties?.utm_source,
        'reddit',
        'Server work_created should receive active UTM attribution via X-OpenTV-Utm-* headers',
      );
      assert.equal(correlatedWork.properties?.od_utm_source, 'reddit');
      assert.equal(correlatedWork.properties?.session_utm_source, 'reddit');
      assert.equal(
        correlatedWork.properties?.first_touch_source,
        'xcom',
        'Server work_created should retain immutable first_touch_source alongside session UTM',
      );
      assert.equal(correlatedWork.properties?.first_utm_source, 'xcom');
      assert.equal(correlatedWork.properties?.first_utm_campaign, 'launch_20261216');
      assert.equal(
        collector.events.some((e) => e.event === 'element_click' || e.event === 'page_resource'),
        false,
        'Lens wildcard autoClick and page_resource streaming must stay disabled',
      );

      // The setup modal emits once per intent, without any pending node data.
      const setupClicks = () => collector.events.filter((e) =>
        e.event === 'element_clicked' && e.properties?.area === 'overlay' &&
        e.properties?.element === 'open_modal' && e.properties?.modal_kind === 'provider-setup',
      );
      await page.waitForSelector('.otv-empty-card', { visible: true });
      await page.click('.otv-empty-card:nth-child(2)');
      await page.waitForSelector('[data-testid="dock-run-btn"]', { visible: true });
      await page.type('.otv-dock-prompt-input', 'private-gate-prompt');
      await page.click('[data-testid="dock-run-btn"]');
      await page.waitForSelector('[data-testid="provider-setup-modal"] [role="dialog"][aria-modal="true"]');
      await page.keyboard.press('Escape');
      await page.click('.otv-canvas-bottom-bar button:has(.otv-bar-run-label)');
      await page.waitForSelector('[data-testid="provider-setup-modal"]');
      await waitForCondition(() => setupClicks().length >= 2, 10_000);
      assert.deepEqual(setupClicks().map((e) => e.properties?.trigger).sort(), ['run_node', 'run_workflow']);
      assert.doesNotMatch(JSON.stringify(setupClicks()), /private-gate-prompt/);

      // 5. Turn OFF telemetry in Settings -> Privacy & data -> Help us improve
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

      // Opt-out immediately clears stored UTM keys and degrades outbound links to clean URLs
      const storageAfterOptOut = await page.evaluate(() => ({
        firstTouch: window.localStorage.getItem('opentv.tracking.first_touch'),
        sessionUtm: window.sessionStorage.getItem('opentv.tracking.session_utm'),
      }));
      assert.equal(storageAfterOptOut.firstTouch, null, 'Opt-out must purge first_touch');
      assert.equal(storageAfterOptOut.sessionUtm, null, 'Opt-out must purge session_utm');

      await page.click('[data-testid="settings-nav-account"]');
      await page.waitForSelector('[data-testid="settings-opendesign-go-link"]', { timeout: 10_000 });
      const optOutAccountLink = await page.$eval(
        '[data-testid="settings-opendesign-go-link"]',
        (el) => ({
          href: (el as HTMLAnchorElement).href,
          attributed: el.getAttribute('data-attributed'),
        }),
      );
      assert.equal(optOutAccountLink.attributed, 'false');
      assert.equal(new URL(optOutAccountLink.href).searchParams.get('od_entry_id'), null);
      assert.equal(new URL(optOutAccountLink.href).searchParams.get('utm_source'), null);

      collector.reset();

      // Navigate after opt-out -> 0 browser events should be sent
      await page.goto(`${url}/usage`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      await page.waitForSelector('[data-testid="usage-view"]', { timeout: 10_000 });
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(collector.events.length, 0, 'Expected 0 events after user opt-out');
      assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
      } finally {
        await page?.close().catch(() => undefined);
        if ('closeAllConnections' in handle.server) {
          handle.server.closeAllConnections();
        }
        await handle.close();
        await collector.close();
      }
    } finally {
      await browser.close();
    }
  });
});
