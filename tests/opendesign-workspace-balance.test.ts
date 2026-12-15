import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import puppeteer from 'puppeteer-core';
import { createServer as createStudio } from '../server/index.ts';
import {
  clearOpenDesignCaches,
  extractUpstreamCostUsd,
  getAgentLinkProfile,
  normalizeOpenDesignRow,
  parseOpenDesignBillingSnapshot,
  parseOpenDesignBillingSummary,
  parseOpenDesignDescriptionPrice,
  parseOpenDesignWorkspacesPayload,
} from '../server/providers/opendesign.ts';
import { loadLocalEnvOnce, ProviderService } from '../server/providers/store.ts';
import {
  estimateModelGenerationCostUsd,
  resolveModelAlias,
} from '../shared/model-presets.ts';
import { checkBrowserLoginOnce } from '../web/src/store/login-poll.ts';

interface WorkspaceMockRecord {
  workspaceId: string;
  workspaceName: string;
  workspaceType: 'personal' | 'team';
  role: string;
  isDefault?: boolean;
  memberCount: number;
  balanceUsd: string;
  planTier: string;
  planStatus: string;
  billingInterval: string | null;
  subscriptionCreditsUsd?: string;
  rechargeCreditsUsd?: string;
  snapshotStatus?: number;
}

async function createWorkspaceFixture(t: TestContext) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'opentv-od-ws-'));
  const amr = path.join(home, '.amr');
  await mkdir(amr, { recursive: true });
  loadLocalEnvOnce(home);

  const originalEnv = process.env;
  process.env = {
    HOME: home,
    USERPROFILE: home,
    AMR_HOME: amr,
    LOCALAPPDATA: home,
    XDG_DATA_HOME: home,
    TEMP: home,
    TMP: home,
    TMPDIR: home,
    OPENTV_VELA_BIN: path.join(home, 'nonexistent-vela'),
    OPENTV_TELEMETRY: '0',
    NO_PROXY: '127.0.0.1,localhost',
    SystemRoot: originalEnv.SystemRoot,
    NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT,
  };
  clearOpenDesignCaches();

  const controlKey = randomUUID();
  const runtimeKey = randomUUID();
  const user2ControlKey = randomUUID();
  const user2RuntimeKey = randomUUID();

  const state: {
    workspacesByToken: Record<string, WorkspaceMockRecord[]>;
    recordedHeaders: Array<{ url: string; workspaceHeader: string | undefined }>;
    summaryStatus: number;
    billingSummaryRequests: number;
    workspacesStatus: number;
    imageActualCostUsd?: number;
    videoActualCostUsd?: number;
    audioActualCostUsd?: number;
    textUsageCostUsd?: number;
  } = {
    workspacesByToken: {
      [`Bearer ${controlKey}`]: [
        {
          workspaceId: 'ws_nexu_team',
          workspaceName: 'nexu',
          workspaceType: 'team',
          role: 'member',
          memberCount: 12,
          balanceUsd: '42.8000',
          planTier: 'team',
          planStatus: 'active',
          billingInterval: 'monthly',
          subscriptionCreditsUsd: '30.0000',
          rechargeCreditsUsd: '12.8000',
        },
        {
          workspaceId: 'ws_personal_amy',
          workspaceName: "Amy Shang's workspace",
          workspaceType: 'personal',
          role: 'owner',
          isDefault: true,
          memberCount: 1,
          balanceUsd: '0.4345',
          planTier: 'go',
          planStatus: 'active',
          billingInterval: 'monthly',
          subscriptionCreditsUsd: '0.0000',
          rechargeCreditsUsd: '0.4345',
        },
      ],
      [`Bearer ${user2ControlKey}`]: [
        {
          workspaceId: 'ws_personal_bob',
          workspaceName: "Bob's workspace",
          workspaceType: 'personal',
          role: 'owner',
          isDefault: true,
          memberCount: 1,
          balanceUsd: '9.5000',
          planTier: 'pro',
          planStatus: 'active',
          billingInterval: 'monthly',
          subscriptionCreditsUsd: '9.5000',
          rechargeCreditsUsd: '0.0000',
        },
      ],
    },
    recordedHeaders: [],
    summaryStatus: 200,
    billingSummaryRequests: 0,
    workspacesStatus: 200,
  };

  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
    'base64',
  );
  const tinyMp4 = Buffer.from('00000018667479706d703432', 'hex');
  const tinyMp3 = Buffer.from('49443303000000000000', 'hex');

  const upstream = createServer(async (req, res) => {
    const url = req.url || '/';
    const auth = req.headers.authorization;
    const wsHeader =
      typeof req.headers['x-vela-workspace-id'] === 'string'
        ? req.headers['x-vela-workspace-id']
        : undefined;

    const json = (body: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (url === '/atlas/api/v1/models') {
      return json({ data: [] });
    }

    if (url.startsWith('/mock-asset/')) {
      const isAudio = url.endsWith('.mp3');
      res.writeHead(200, { 'Content-Type': isAudio ? 'audio/mpeg' : 'image/png' });
      res.end(isAudio ? tinyMp3 : tinyPng);
      return;
    }

    if (url === '/api/v1/workspaces') {
      if (!auth || !state.workspacesByToken[auth]) return json({ error: 'unauthorized' }, 401);
      if (state.workspacesStatus !== 200) return json({ error: 'ws_failed' }, state.workspacesStatus);
      const items = state.workspacesByToken[auth].map((w) => ({
        workspaceId: w.workspaceId,
        workspaceName: w.workspaceName,
        workspaceType: w.workspaceType,
        role: w.role,
        ...(w.isDefault ? { isDefault: true } : {}),
        memberCount: w.memberCount,
        memberStatus: 'active',
        lifecycleState: 'active',
      }));
      return json({ items });
    }

    const snapMatch = /^\/api\/v1\/workspaces\/([^/]+)\/billing\/snapshot$/.exec(url);
    if (snapMatch) {
      if (!auth || !state.workspacesByToken[auth]) return json({ error: 'unauthorized' }, 401);
      const wsId = decodeURIComponent(snapMatch[1]);
      const ws = state.workspacesByToken[auth].find((w) => w.workspaceId === wsId);
      if (!ws) return json({ error: 'not_found' }, 404);
      if (ws.snapshotStatus && ws.snapshotStatus !== 200) {
        return json({ error: 'snapshot_error' }, ws.snapshotStatus);
      }
      const breakdown: Array<{ kind: string; amountUsd: string }> = [];
      if (ws.subscriptionCreditsUsd !== undefined) {
        breakdown.push({ kind: 'plan_grant', amountUsd: ws.subscriptionCreditsUsd });
      }
      if (ws.rechargeCreditsUsd !== undefined) {
        breakdown.push({ kind: 'recharge', amountUsd: ws.rechargeCreditsUsd });
      }
      return json({
        schemaVersion: 1,
        billingMode: 'shared',
        workspaceId: ws.workspaceId,
        billing: { billingState: ws.planStatus, planId: ws.planTier },
        plan: {
          tier: ws.planTier,
          interval: ws.billingInterval,
          status: ws.planStatus,
          currentPeriodEnd: '2026-12-24T00:00:00.000Z',
        },
        wallet: {
          balanceUsd: ws.balanceUsd,
          expiresAt: '2026-12-24T00:00:00.000Z',
          updatedAt: '2026-12-15T13:15:00.000Z',
        },
        walletBreakdown: breakdown,
      });
    }

    if (url === '/api/v1/billing/summary') {
      state.billingSummaryRequests += 1;
      if (!auth || !state.workspacesByToken[auth]) return json({ error: 'unauthorized' }, 401);
      if (state.summaryStatus !== 200) return json({ error: 'summary_error' }, state.summaryStatus);
      const personal = state.workspacesByToken[auth].find((w) => w.workspaceType === 'personal');
      if (!personal) return json({ error: 'not_found' }, 404);
      return json({
        balanceUsd: personal.balanceUsd,
        subscriptionCreditsUsd: personal.subscriptionCreditsUsd ?? '0.0000',
        rechargeCreditsUsd: personal.rechargeCreditsUsd ?? personal.balanceUsd,
        totalAvailableCreditsUsd: personal.balanceUsd,
        membershipTier: personal.planTier,
        billingInterval: personal.billingInterval,
        subscriptionStatus: personal.planStatus,
        subscriptionEntitlementStatus: personal.planStatus,
        subscriptionCurrentPeriodEnd: '2026-12-24T00:00:00.000Z',
        totalConsumedUsd: '1.2500',
        todayConsumedUsd: '0.1200',
        updatedAt: '2026-12-15T13:15:00.000Z',
      });
    }

    if (url === '/api/v1/media/models?include_audio=true') {
      state.recordedHeaders.push({ url, workspaceHeader: wsHeader });
      const baseModels = [
        {
          model: 'nano-banana-3',
          kind: 'image',
          display_name: 'Nano Banana 3',
          description: 'Crisp image generation ($0.017/image).',
          enabled: true,
        },
        {
          model: 'happywan',
          kind: 'video',
          display_name: 'HappyWan',
          description: 'Fast video generation ($0.045/s).',
          enabled: true,
          capabilities: {
            durations: { values: [5, 10], default: 5 },
            resolutions: { values: ['720p', '1080p'], default: '720p' },
          },
        },
        {
          model: 'byteplus-tts-2',
          kind: 'audio_speech',
          display_name: 'BytePlus Seed Speech',
          description: 'Fast multilingual TTS ($0.03/1K characters).',
          enabled: true,
        },
      ];
      if (wsHeader === 'ws_nexu_team') {
        baseModels.push({
          model: 'magi-2',
          kind: 'video',
          display_name: 'MAGI-2 Team',
          description: 'Team flagship video ($0.05/s).',
          enabled: true,
          capabilities: {
            durations: { values: [5], default: 5 },
            resolutions: { values: ['1080p'], default: '1080p' },
          },
        });
      }
      return json({ models: baseModels });
    }

    if (url === '/link/v1/models') {
      state.recordedHeaders.push({ url, workspaceHeader: wsHeader });
      const data = [
        {
          id: 'deepseek-v4.1-flash',
          name: 'DeepSeek V4.1 Flash',
          default: true,
          enabled: true,
          architecture: { input_modalities: ['text'], output_modalities: ['text'] },
        },
        ...(wsHeader === 'ws_nexu_team'
          ? [
              {
                id: 'claude-sonnet-5.5',
                name: 'Claude Sonnet 5.5 Team',
                enabled: true,
                architecture: { input_modalities: ['text'], output_modalities: ['text'] },
              },
            ]
          : []),
      ];
      return json({ data });
    }

    if (url === '/link/v1/chat/completions') {
      state.recordedHeaders.push({ url, workspaceHeader: wsHeader });
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw) as { model?: string };
      return json({
        choices: [{ message: { content: `ok:${body.model ?? ''}:${wsHeader ?? 'none'}` } }],
        usage: {
          prompt_tokens: 1200,
          completion_tokens: 800,
          total_tokens: 2000,
          ...(state.textUsageCostUsd !== undefined ? { cost_usd: state.textUsageCostUsd } : {}),
        },
      });
    }

    if (url === '/api/v1/media/images/generations') {
      state.recordedHeaders.push({ url, workspaceHeader: wsHeader });
      return json({ task_id: 'img-task-1' });
    }
    if (url === '/api/v1/media/images/tasks/img-task-1') {
      state.recordedHeaders.push({ url, workspaceHeader: wsHeader });
      return json({
        status: 'succeeded',
        assets: [{ url: `${apiUrl}/mock-asset/out.png` }],
        ...(state.imageActualCostUsd !== undefined
          ? { actual_cost_usd: state.imageActualCostUsd }
          : {}),
      });
    }

    if (url === '/api/v1/media/videos/tasks') {
      state.recordedHeaders.push({ url, workspaceHeader: wsHeader });
      return json({ task_id: 'vid-task-1' });
    }
    if (url === '/api/v1/media/videos/tasks/vid-task-1') {
      state.recordedHeaders.push({ url, workspaceHeader: wsHeader });
      return json({
        status: 'succeeded',
        ...(state.videoActualCostUsd !== undefined
          ? { usage: { cost_usd: state.videoActualCostUsd } }
          : {}),
      });
    }
    if (url === '/api/v1/media/videos/tasks/vid-task-1/content') {
      state.recordedHeaders.push({ url, workspaceHeader: wsHeader });
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      res.end(tinyMp4);
      return;
    }

    if (url === '/api/v1/media/audio/speech') {
      state.recordedHeaders.push({ url, workspaceHeader: wsHeader });
      return json({ task_id: 'aud-task-1' });
    }
    if (url === '/api/v1/media/audio/tasks/aud-task-1') {
      state.recordedHeaders.push({ url, workspaceHeader: wsHeader });
      return json({
        status: 'succeeded',
        assets: [{ url: `${apiUrl}/mock-asset/out.mp3` }],
        ...(state.audioActualCostUsd !== undefined
          ? { cost_usd: state.audioActualCostUsd }
          : {}),
      });
    }

    return json({ error: 'not_found' }, 404);
  });

  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const address = upstream.address();
  assert.ok(address && typeof address === 'object');
  const apiUrl = `http://127.0.0.1:${address.port}`;

  const signInAs = async (which: 'amy' | 'bob') => {
    const prod =
      which === 'amy'
        ? {
            apiUrl,
            linkUrl: `${apiUrl}/link`,
            controlKey,
            runtimeKey,
            user: {
              id: 'nw6rji66f3lckec7iugxjkhp',
              email: 'shangxinyu@refly.ai',
              name: 'Amy Shang',
            },
          }
        : {
            apiUrl,
            linkUrl: `${apiUrl}/link`,
            controlKey: user2ControlKey,
            runtimeKey: user2RuntimeKey,
            user: {
              id: 'bob-user-2',
              email: 'bob@example.com',
              name: 'Bob',
            },
          };
    await writeFile(path.join(amr, 'config.json'), JSON.stringify({ profiles: { prod } }));
    clearOpenDesignCaches();
  };

  const signOut = async () => {
    await rm(path.join(amr, 'config.json'), { force: true });
    clearOpenDesignCaches();
  };

  const providers = new ProviderService(path.join(home, 'config.json'));
  await providers.upsertProvider({
    id: 'atlascloud',
    kind: 'atlascloud',
    enabled: true,
    baseUrl: `${apiUrl}/atlas`,
    apiKey: '',
  });

  t.after(async () => {
    process.env = originalEnv;
    clearOpenDesignCaches();
    upstream.close();
    upstream.closeAllConnections();
    await rm(home, { recursive: true, force: true });
  });

  return { home, amr, apiUrl, state, providers, signInAs, signOut };
}

test('parsers normalize workspaces, billing snapshots/summaries, pricing descriptions, and cost estimates', () => {
  const workspaces = parseOpenDesignWorkspacesPayload({
    items: [
      {
        workspaceId: 'ws_z',
        workspaceName: 'Zeta Team',
        workspaceType: 'team',
        role: 'member',
        memberStatus: 'active',
        lifecycleState: 'active',
      },
      {
        workspaceId: 'ws_deleted',
        workspaceName: 'Deleted Team',
        workspaceType: 'team',
        lifecycleState: 'deleted',
      },
      {
        workspaceId: 'ws_nexu',
        workspaceName: 'nexu',
        workspaceType: 'team',
        role: 'owner',
        memberCount: 8,
        memberStatus: 'active',
        lifecycleState: 'active',
      },
      {
        workspaceId: 'ws_personal',
        workspaceName: 'Personal',
        workspaceType: 'personal',
        isDefault: true,
        role: 'owner',
        memberStatus: 'active',
        lifecycleState: 'active',
      },
    ],
  });
  assert.deepEqual(
    workspaces.map((w) => w.workspaceId),
    ['ws_personal', 'ws_nexu', 'ws_z'],
  );

  const snapshot = parseOpenDesignBillingSnapshot({
    billingMode: 'shared',
    billing: { billingState: 'active', planId: 'pro' },
    plan: { tier: 'pro', interval: 'month', status: 'active' },
    wallet: { balanceUsd: '115.9782', updatedAt: '2026-12-15T13:12:38.997Z' },
    walletBreakdown: [
      { kind: 'plan_grant', amountUsd: '100.0000' },
      { kind: 'recharge', amountUsd: '15.9782' },
    ],
  });
  assert.ok(snapshot);
  assert.equal(snapshot.balanceUsd, 115.9782);
  assert.equal(snapshot.subscriptionCreditsUsd, 100);
  assert.equal(snapshot.rechargeCreditsUsd, 15.9782);
  assert.equal(snapshot.planTier, 'pro');

  const summary = parseOpenDesignBillingSummary({
    balanceUsd: '0.4345',
    subscriptionCreditsUsd: '0.0000',
    rechargeCreditsUsd: '0.4345',
    totalAvailableCreditsUsd: '0.4345',
    membershipTier: 'go',
    billingInterval: 'monthly',
    subscriptionEntitlementStatus: 'active',
    totalConsumedUsd: '4.0218',
    todayConsumedUsd: '1.8877',
  });
  assert.ok(summary);
  assert.equal(summary.balanceUsd, 0.4345);
  assert.equal(summary.planTier, 'go');
  assert.equal(summary.rechargeCreditsUsd, 0.4345);
  assert.equal(summary.totalConsumedUsd, 4.0218);

  assert.deepEqual(parseOpenDesignDescriptionPrice('Fast TTS ($0.03/1K characters).', 'audio'), {
    priceUsd: 0.03,
    priceUnit: '1k-chars',
  });
  assert.deepEqual(parseOpenDesignDescriptionPrice('Video ($0.048–$0.052/s).', 'video'), {
    priceUsd: 0.048,
    priceUnit: 'second',
  });
  assert.deepEqual(parseOpenDesignDescriptionPrice('Image ($0.018/image).', 'image'), {
    priceUsd: 0.018,
    priceUnit: 'image',
  });
  assert.equal(extractUpstreamCostUsd({ usage: { credits_used: 2250, credits_per_usd: 10_000 } }), 0.225);

  // resolveModelAlias MUST keep opendesign: prefix and bare OpenDesign model IDs intact for routing.
  assert.equal(resolveModelAlias('opendesign:nano-banana-3'), 'opendesign:nano-banana-3');
  assert.equal(resolveModelAlias('seedream-5.5'), 'seedream-5.5');
  assert.equal(resolveModelAlias('happywan-lite'), 'happywan-lite');
  assert.equal(resolveModelAlias('kling-4.5-preview'), 'kling-4.5-preview');

  // OpenDesign normalized rows carry parsed/curated prices and never default to $0.0000 or NaN.
  const happywan = normalizeOpenDesignRow({
    model: 'happywan',
    kind: 'video',
    display_name: 'HappyWan',
  });
  assert.ok(happywan);
  assert.equal(happywan.priceUsd, 0.045);
  assert.equal(estimateModelGenerationCostUsd(happywan, { durationSec: 5 }), 0.225);
  assert.equal(
    estimateModelGenerationCostUsd(happywan, { durationSec: Number.NaN, count: Number.NaN }),
    0.225,
  );
  assert.equal(
    estimateModelGenerationCostUsd(happywan, { durationSec: 5, actualCostUsd: 0.19 }),
    0.19,
  );
  assert.ok(
    estimateModelGenerationCostUsd({
      id: 'opendesign:seedream-5.5',
      modality: 'image',
      providerKind: 'opendesign-account',
    }) > 0,
  );
  assert.ok(
    estimateModelGenerationCostUsd({
      id: 'opendesign:custom-unlisted-model',
      modality: 'image',
      providerKind: 'opendesign-account',
    }) > 0,
  );
});

test('fails closed without querying personal billing summary when /api/v1/workspaces fails and no workspace preference exists', async (t) => {
  const { providers, state, signInAs } = await createWorkspaceFixture(t);
  await signInAs('amy');
  state.workspacesStatus = 500;
  state.summaryStatus = 200;
  state.billingSummaryRequests = 0;

  const status = await providers.getAccountStatus(true);
  assert.equal(status.billing, undefined);
  assert.ok(status.billingSyncWarning);
  assert.equal(status.workspaceId, undefined);
  assert.equal(state.billingSummaryRequests, 0);

  // Legacy/mock servers that omit /api/v1/workspaces (404) skip summary lookup without a warning.
  clearOpenDesignCaches();
  state.workspacesStatus = 404;
  state.billingSummaryRequests = 0;
  const legacy = await providers.getAccountStatus(true);
  assert.equal(legacy.billing, undefined);
  assert.equal(legacy.billingSyncWarning, undefined);
  assert.equal(state.billingSummaryRequests, 0);
  state.workspacesStatus = 200;
});

test('getAgentLinkProfile reconciles persisted revoked workspace on cold cache and fails closed when workspaces fail', async (t) => {
  const { providers, state, signInAs } = await createWorkspaceFixture(t);
  await signInAs('amy');
  await writeFile(
    providers.configPath,
    JSON.stringify({
      openDesignWorkspaceByUser: {
        nw6rji66f3lckec7iugxjkhp: 'ws_revoked_removed',
      },
    }),
  );
  clearOpenDesignCaches();

  const reconciled = await providers.getAgentLinkProfile();
  assert.equal(reconciled?.workspaceId, 'ws_personal_amy');

  clearOpenDesignCaches();
  state.workspacesStatus = 500;
  const failed = await providers.getAgentLinkProfile();
  assert.ok(failed);
  assert.equal(failed?.workspaceId, undefined);
  assert.ok(failed?.runtimeKey);
  state.workspacesStatus = 200;
});

test('POST /api/account/workspace rejects with 400 when the profile has no user identity to persist', async (t) => {
  const { home, amr, providers, signInAs } = await createWorkspaceFixture(t);
  await signInAs('amy');
  const amrConfigPath = path.join(amr, 'config.json');
  const amrConfig = JSON.parse(await readFile(amrConfigPath, 'utf8')) as {
    profiles: { prod: Record<string, unknown> };
  };
  delete amrConfig.profiles.prod.user;
  await writeFile(amrConfigPath, JSON.stringify(amrConfig));
  clearOpenDesignCaches();

  const studio = await createStudio({
    projectsDir: path.join(home, 'projects'),
    configPath: providers.configPath,
    templatesPath: path.join(home, 'templates.json'),
    enableWatcher: false,
    writeRuntimeState: false,
  });
  t.after(() => studio.close());
  const { url } = await studio.listen(0, '127.0.0.1');

  const res = await fetch(`${url}/api/account/workspace`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId: 'ws_personal_amy' }),
  });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error: string };
  assert.match(body.error, /unable to determine OpenDesign user identity/);
  const persisted = JSON.parse(await readFile(providers.configPath, 'utf8')) as {
    openDesignWorkspaceByUser?: unknown;
  };
  assert.equal(persisted.openDesignWorkspaceByUser, undefined);
});

test('browser login poll keeps polling when a concurrent account refresh supersedes a stale status response', async () => {
  let loginAttempt = 1;
  let accountRequest = 5;
  let signedIn = false;
  const applied: Array<{ signedIn?: boolean }> = [];

  const keepPolling = await checkBrowserLoginOnce({
    attempt: 1,
    getLoginAttempt: () => loginAttempt,
    nextAccountRequest: () => ++accountRequest,
    getAccountRequest: () => accountRequest,
    isSignedIn: () => signedIn,
    fetchStatus: async () => {
      // Simulate a concurrent refreshAccount bumping accountRequest while the poll request is in flight.
      accountRequest += 1;
      return { signedIn: true };
    },
    onSignedIn: (status) => {
      applied.push(status);
    },
  });
  assert.equal(keepPolling, false);
  assert.equal(applied.length, 0);

  const stopPolling = await checkBrowserLoginOnce({
    attempt: 1,
    getLoginAttempt: () => loginAttempt,
    nextAccountRequest: () => ++accountRequest,
    getAccountRequest: () => accountRequest,
    isSignedIn: () => signedIn,
    fetchStatus: async () => ({ signedIn: true }),
    onSignedIn: (status) => {
      applied.push(status);
      signedIn = true;
    },
  });
  assert.equal(stopPolling, true);
  assert.equal(applied.length, 1);

  let fetched = false;
  const stopped = await checkBrowserLoginOnce({
    attempt: 1,
    getLoginAttempt: () => 2,
    nextAccountRequest: () => {
      throw new Error('should not request');
    },
    getAccountRequest: () => accountRequest,
    isSignedIn: () => false,
    fetchStatus: async () => {
      fetched = true;
      return { signedIn: true };
    },
    onSignedIn: () => {},
  });
  assert.equal(stopped, true);
  assert.equal(fetched, false);
});

test('account status syncs workspaces and balances, switches to team workspace, propagates x-vela-workspace-id, and computes non-zero OpenDesign costs', async (t) => {
  const { home, providers, state, signInAs, signOut } = await createWorkspaceFixture(t);
  await signInAs('amy');

  const studio = await createStudio({
    projectsDir: path.join(home, 'projects'),
    configPath: providers.configPath,
    templatesPath: path.join(home, 'templates.json'),
    enableWatcher: false,
    writeRuntimeState: false,
  });
  t.after(() => studio.close());
  const { url } = await studio.listen(0, '127.0.0.1');

  // 1. Default personal Go account status includes workspace list + real personal balance ($0.4345).
  const initialRes = await fetch(`${url}/api/account/status?refresh=true`);
  assert.equal(initialRes.status, 200);
  const initialBody = (await initialRes.json()) as { account: any };
  assert.equal(initialBody.account.signedIn, true);
  assert.equal(initialBody.account.email, 'shangxinyu@refly.ai');
  assert.equal(initialBody.account.plan, 'go');
  assert.equal(initialBody.account.workspaceId, 'ws_personal_amy');
  assert.equal(initialBody.account.workspaceType, 'personal');
  assert.equal(initialBody.account.billing.balanceUsd, 0.4345);
  assert.equal(initialBody.account.billing.rechargeCreditsUsd, 0.4345);
  assert.equal(initialBody.account.workspaces.length, 2);

  // 2. Switching to team workspace `nexu` persists selection, syncs team balance ($42.8000), and propagates x-vela-workspace-id.
  const switchRes = await fetch(`${url}/api/account/workspace`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId: 'ws_nexu_team' }),
  });
  assert.equal(switchRes.status, 200);
  const switchedBody = (await switchRes.json()) as { account: any };
  assert.equal(switchedBody.account.workspaceId, 'ws_nexu_team');
  assert.equal(switchedBody.account.workspaceName, 'nexu');
  assert.equal(switchedBody.account.workspaceType, 'team');
  assert.equal(switchedBody.account.plan, 'team');
  assert.equal(switchedBody.account.billing.balanceUsd, 42.8);
  assert.equal(switchedBody.account.billing.subscriptionCreditsUsd, 30);
  assert.equal(switchedBody.account.billing.rechargeCreditsUsd, 12.8);

  // 2b. Settings endpoint does NOT expose internal workspace mapping, and /api/account/balance reflects active team workspace.
  const settingsRes = await fetch(`${url}/api/settings`);
  assert.equal(settingsRes.status, 200);
  const settingsBody = (await settingsRes.json()) as { settings: Record<string, unknown> };
  assert.equal('openDesignWorkspaceByUser' in settingsBody.settings, false);

  const teamBalanceRes = await fetch(`${url}/api/account/balance`);
  assert.equal(teamBalanceRes.status, 200);
  const teamBalanceBody = (await teamBalanceRes.json()) as { availableUsd: number | null };
  assert.equal(teamBalanceBody.availableUsd, 42.8);

  state.recordedHeaders.length = 0;
  const modelsRes = await fetch(`${url}/api/models?providerId=opendesign-account&refresh=true`);
  assert.equal(modelsRes.status, 200);
  const modelsBody = (await modelsRes.json()) as { models: Array<{ id: string }> };
  assert.ok(modelsBody.models.some((m) => m.id === 'opendesign:magi-2'));
  assert.ok(modelsBody.models.some((m) => m.id === 'opendesign:claude-sonnet-5.5'));
  assert.ok(
    state.recordedHeaders.some(
      (h) => h.url.includes('/api/v1/media/models') && h.workspaceHeader === 'ws_nexu_team',
    ),
  );
  assert.ok(
    state.recordedHeaders.some(
      (h) => h.url === '/link/v1/models' && h.workspaceHeader === 'ws_nexu_team',
    ),
  );

  // 3. Generations propagate x-vela-workspace-id and compute non-zero cost (actual or estimated).
  state.recordedHeaders.length = 0;
  state.imageActualCostUsd = 0.025;
  const textOut = await providers.generateText({
    model: 'opendesign:deepseek-v4.1-flash',
    messages: [{ role: 'user', content: 'hello' }],
  });
  assert.ok(textOut.content.includes('ws_nexu_team'));
  assert.ok(textOut.estimatedCostUsd > 0);

  const imgOut = await providers.generateImage({
    model: 'opendesign:nano-banana-3',
    prompt: 'cyberpunk street',
  });
  assert.equal(imgOut.estimatedCostUsd, 0.025);
  assert.ok(
    state.recordedHeaders.some(
      (h) => h.url === '/api/v1/media/images/generations' && h.workspaceHeader === 'ws_nexu_team',
    ),
  );

  const vidOut = await providers.generateVideo({
    model: 'opendesign:happywan',
    prompt: 'camera push in',
    duration: 5,
  });
  assert.equal(vidOut.estimatedCostUsd, 0.225);
  assert.ok(
    state.recordedHeaders.some(
      (h) => h.url === '/api/v1/media/videos/tasks' && h.workspaceHeader === 'ws_nexu_team',
    ),
  );

  const audOut = await providers.generateAudio({
    model: 'opendesign:byteplus-tts-2',
    prompt: '欢迎来到 OpenTV 工作室。',
  });
  assert.ok(audOut.estimatedCostUsd > 0);
  assert.ok(
    state.recordedHeaders.some(
      (h) => h.url === '/api/v1/media/audio/speech' && h.workspaceHeader === 'ws_nexu_team',
    ),
  );

  // 4. Reject unknown/foreign workspace IDs cleanly without overwriting selection.
  const badSwitch = await fetch(`${url}/api/account/workspace`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId: 'ws_unknown_foreign' }),
  });
  assert.equal(badSwitch.status, 404);

  // 5. Team workspace snapshot failure never leaks personal balance into team view or /api/account/balance.
  const amyTeam = Object.values(state.workspacesByToken)[0].find(
    (w) => w.workspaceId === 'ws_nexu_team',
  )!;
  amyTeam.snapshotStatus = 500;
  const failedTeamRes = await fetch(`${url}/api/account/status?refresh=true`);
  const failedTeamBody = (await failedTeamRes.json()) as { account: any };
  assert.equal(failedTeamBody.account.workspaceId, 'ws_nexu_team');
  assert.equal(failedTeamBody.account.billing, undefined);
  assert.ok(failedTeamBody.account.billingSyncWarning);
  const failedTeamBalanceRes = await fetch(`${url}/api/account/balance`);
  assert.equal(((await failedTeamBalanceRes.json()) as { availableUsd: number | null }).availableUsd, null);

  // 5b. P0 fail-closed: when /api/v1/workspaces fails while a team workspace is persisted,
  // personal /api/v1/billing/summary MUST NOT be queried or returned, and workspace switching must reject.
  state.workspacesStatus = 500;
  const failedWsAndSnapRes = await fetch(`${url}/api/account/status?refresh=true`);
  const failedWsAndSnapBody = (await failedWsAndSnapRes.json()) as { account: any };
  assert.equal(failedWsAndSnapBody.account.workspaceId, 'ws_nexu_team');
  assert.equal(failedWsAndSnapBody.account.billing, undefined);
  assert.ok(failedWsAndSnapBody.account.billingSyncWarning);
  const failedWsBalanceRes = await fetch(`${url}/api/account/balance`);
  assert.equal(((await failedWsBalanceRes.json()) as { availableUsd: number | null }).availableUsd, null);

  const switchWhileUnavailable = await fetch(`${url}/api/account/workspace`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId: 'ws_personal_amy' }),
  });
  assert.equal(switchWhileUnavailable.status, 400);

  state.workspacesStatus = 200;
  amyTeam.snapshotStatus = 200;

  // 6. Switching OpenDesign user never leaks Amy's team workspace into Bob's session.
  await signInAs('bob');
  const bobRes = await fetch(`${url}/api/account/status?refresh=true`);
  const bobBody = (await bobRes.json()) as { account: any };
  assert.equal(bobBody.account.email, 'bob@example.com');
  assert.equal(bobBody.account.workspaceId, 'ws_personal_bob');
  assert.equal(bobBody.account.workspaceType, 'personal');
  assert.equal(bobBody.account.billing.balanceUsd, 9.5);

  // 7. Signed-out degrades cleanly with no errors.
  await signOut();
  const signedOutRes = await fetch(`${url}/api/account/status?refresh=true`);
  const signedOutBody = (await signedOutRes.json()) as { account: any };
  assert.equal(signedOutBody.account.signedIn, false);
  assert.equal(signedOutBody.account.billing, undefined);
  assert.equal(signedOutBody.account.workspaceId, undefined);
});

test('offline or unreachable AMR API degrades gracefully without throwing 500', async (t) => {
  const { home, amr, providers } = await createWorkspaceFixture(t);
  // Point apiUrl at an unreachable loopback port to simulate offline mode.
  await writeFile(
    path.join(amr, 'config.json'),
    JSON.stringify({
      profiles: {
        prod: {
          apiUrl: 'http://127.0.0.1:1',
          linkUrl: 'http://127.0.0.1:1',
          controlKey: 'offline-key',
          user: { id: 'offline-u1', email: 'offline@example.com', name: 'Offline User' },
        },
      },
    }),
  );
  clearOpenDesignCaches();

  const status = await providers.getAccountStatus(true);
  assert.equal(status.signedIn, true);
  assert.equal(status.email, 'offline@example.com');
  assert.equal(typeof status.connectorInstalled, 'boolean');
  assert.equal(status.billing, undefined);
  assert.ok(status.billingSyncWarning);
  assert.ok(home);
});

test('getAgentLinkProfile isolates accounts without user.id, reconciles revoked workspaces, and tolerates malformed config', async (t) => {
  const { amr, apiUrl, providers, signInAs } = await createWorkspaceFixture(t);
  await signInAs('amy');
  await providers.setActiveOpenDesignWorkspace('ws_nexu_team');
  const amyProfile = await providers.getAgentLinkProfile();
  assert.equal(amyProfile?.workspaceId, 'ws_nexu_team');

  // Switch credentials in ~/.amr/config.json to a different token WITHOUT user.id (and without clearing caches manually):
  // getAgentLinkProfile MUST NOT leak Amy's cached team workspaceId via tokenHash mismatch.
  await writeFile(
    path.join(amr, 'config.json'),
    JSON.stringify({
      profiles: {
        prod: {
          apiUrl,
          linkUrl: `${apiUrl}/link`,
          controlKey: 'other-account-control-key',
          runtimeKey: 'other-account-runtime-key',
        },
      },
    }),
  );
  const otherProfile = await getAgentLinkProfile();
  assert.equal(otherProfile?.workspaceId, undefined);

  // Persisted revoked workspace + malformed non-string entries in config.json must reconcile cleanly.
  await signInAs('amy');
  await writeFile(
    providers.configPath,
    JSON.stringify({
      openDesignWorkspaceByUser: {
        nw6rji66f3lckec7iugxjkhp: 'ws_revoked_removed',
        malformedUser: 12345,
      },
      settings: {
        openDesignWorkspaceByUser: ['not-an-object'],
      },
    }),
  );
  clearOpenDesignCaches();
  const reconciled = await providers.getAccountStatus(true);
  assert.equal(reconciled.workspaceId, 'ws_personal_amy');
  const reconciledLink = await providers.getAgentLinkProfile();
  assert.equal(reconciledLink?.workspaceId, 'ws_personal_amy');
});

test('headless browser verifies Account workspace switch, Usage cloud balance separation, and Canvas header billing popover', async (t) => {
  const executablePath =
    process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const captureDir = process.env.OPENTV_CAPTURE_DIR;
  if (!existsSync(executablePath) || !existsSync('web/dist/index.html')) {
    return t.skip('Requires npm run build and local Chrome');
  }

  const { home, providers, signInAs, state } = await createWorkspaceFixture(t);
  await signInAs('amy');

  const studio = await createStudio({
    projectsDir: path.join(home, 'projects'),
    configPath: providers.configPath,
    templatesPath: path.join(home, 'templates.json'),
    enableWatcher: false,
    writeRuntimeState: false,
  });

  // Seed a project with realistic OpenDesign estimated cost so Canvas & Usage show distinct cloud vs local numbers.
  const created = await studio.store.createProject({
    name: 'Project 9',
    kind: 'short-drama',
    aspectRatio: '9:16',
  });
  await studio.store.addProjectCost(created.project.id, 0.225);
  const canvas = await studio.store.getCanvas(created.project.id, created.project.activeCanvasId);
  if (canvas) {
    canvas.nodes.push({
      id: 'node-video-1',
      type: 'video',
      position: { x: 180, y: 120 },
      data: {
        label: 'Shot 1 · HappyWan',
        nodeType: 'video',
        status: 'completed',
        model: 'opendesign:happywan',
        providerId: 'opendesign-account',
        durationSec: 5,
        lastCostUsd: 0.225,
        takeHistory: [
          {
            id: 'take-1',
            createdAt: new Date().toISOString(),
            modelId: 'opendesign:happywan',
            providerId: 'opendesign-account',
            prompt: 'Cinematic rain shot',
            costUsd: 0.225,
          },
        ],
      },
    });
    await studio.store.updateCanvas(created.project.id, canvas.id, {
      nodes: canvas.nodes,
    });
  }

  const browser = await puppeteer.launch({
    executablePath,
    args: ['--no-sandbox', '--accept-lang=zh-CN,zh', '--disable-setuid-sandbox', '--disable-gpu'],
  });
  t.after(async () => {
    await browser.close();
    await studio.close();
  });

  const { url } = await studio.listen(0, '127.0.0.1');
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  page.setDefaultTimeout(12_000);
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem('opentv:locale', 'zh-CN');
    localStorage.setItem('opentv:theme', 'dark');
  });

  const capture = async (name: string) => {
    if (!captureDir) return;
    await mkdir(captureDir, { recursive: true });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await new Promise((r) => setTimeout(r, 250));
    await page.screenshot({ path: path.join(captureDir, `${name}.png`) });
  };

  // 1. Settings -> Account: initially shows personal Go workspace ($0.4345).
  await page.goto(`${url}/settings/account`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="account-cloud-balance"]');
  await page.waitForFunction(
    () => document.querySelector('[data-testid="account-cloud-balance"]')?.textContent?.trim() === '$0.4345',
  );
  const personalWorkspaceText = await page.$eval(
    '[data-testid="account-workspace-badge"]',
    (el) => el.textContent?.trim(),
  );
  assert.ok(personalWorkspaceText?.includes('个人空间'));

  // Switch workspace to team `nexu` in Account page.
  await page.click('[data-testid="account-workspace-select"]');
  await page.waitForSelector('[data-testid="account-workspace-select-option-ws_nexu_team"]', {
    visible: true,
  });
  await page.click('[data-testid="account-workspace-select-option-ws_nexu_team"]');
  await page.waitForFunction(
    () => document.querySelector('[data-testid="account-cloud-balance"]')?.textContent?.trim() === '$42.8000',
  );
  const teamBadgeText = await page.$eval(
    '[data-testid="account-workspace-badge"]',
    (el) => el.textContent?.trim(),
  );
  assert.ok(teamBadgeText?.includes('nexu'));
  await capture('after-01-settings-account-nexu');

  // 2. Settings -> Subscription & Usage: shows OpenDesign cloud workspace `nexu` ($42.8000) separated from local est. spend ($0.2250).
  await page.click('[data-testid="settings-nav-usage"]');
  await page.waitForSelector('[data-testid="usage-cloud-balance"]');
  await page.waitForFunction(
    () => document.querySelector('[data-testid="usage-cloud-balance"]')?.textContent?.trim() === '$42.8000',
  );
  const usagePlanLabel = await page.$eval(
    '[data-testid="settings-usage-plan-label"]',
    (el) => el.textContent?.trim(),
  );
  assert.ok(usagePlanLabel?.includes('nexu'));
  const localSpendText = await page.$eval(
    '[data-testid="usage-local-spend"]',
    (el) => el.textContent?.trim(),
  );
  assert.equal(localSpendText, '$0.2250');

  // Simulate cloud balance deduction after a run and verify live Refresh button updates balance without reload.
  const nexuRecord = Object.values(state.workspacesByToken)[0].find(
    (w) => w.workspaceId === 'ws_nexu_team',
  )!;
  nexuRecord.balanceUsd = '42.5750';
  nexuRecord.rechargeCreditsUsd = '12.5750';
  // Dismiss any earlier switch toast so the Usage page screenshot is completely clear.
  await page.evaluate(() => {
    document.querySelectorAll<HTMLButtonElement>('.otv-toast button').forEach((b) => b.click());
  });
  await page.click('[data-testid="usage-refresh-cloud-btn"]');
  await page.waitForFunction(
    () => document.querySelector('[data-testid="usage-cloud-balance"]')?.textContent?.trim() === '$42.5750',
  );
  await capture('after-02-settings-usage-nexu');

  // 3. Canvas Header: topbar shows `nexu` + `$42.58` (NOT unlabeled `$0.0000`) and Popover shows both cloud balance & local project spend.
  await page.goto(`${url}/projects/${created.project.id}/canvas/${created.project.activeCanvasId}`, {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForSelector('[data-testid="canvas-cost-pill"]');
  await page.waitForFunction(() => {
    const text = document.querySelector('[data-testid="canvas-cost-pill"]')?.textContent ?? '';
    return text.includes('nexu') && text.includes('$42.58');
  });
  await capture('after-03-canvas-header-nexu');

  // Open Billing & Spend popover and verify clear distinction between cloud balance ($42.5750) and local project spend ($0.2250).
  await page.click('[data-testid="canvas-cost-pill"]');
  await page.waitForSelector('[data-testid="canvas-billing-popover"]', { visible: true });
  const popCloud = await page.$eval(
    '[data-testid="canvas-popover-cloud-balance"]',
    (el) => el.textContent?.trim(),
  );
  const popProject = await page.$eval(
    '[data-testid="canvas-popover-project-spend"]',
    (el) => el.textContent?.trim(),
  );
  assert.equal(popCloud, '$42.5750');
  assert.equal(popProject, '$0.2250');
  await capture('after-04-canvas-billing-popover');

  // 4. Switch back to personal workspace directly from Canvas Popover and verify persistence across reload.
  await page.click('[data-testid="canvas-workspace-select"]');
  await page.waitForSelector('[data-testid="canvas-workspace-select-option-ws_personal_amy"]', {
    visible: true,
  });
  await page.click('[data-testid="canvas-workspace-select-option-ws_personal_amy"]');
  await page.waitForFunction(
    () => document.querySelector('[data-testid="canvas-popover-cloud-balance"]')?.textContent?.trim() === '$0.4345',
  );

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="canvas-cost-pill"]');
  await page.waitForFunction(() => {
    const text = document.querySelector('[data-testid="canvas-cost-pill"]')?.textContent ?? '';
    return text.includes('$0.4345');
  });
});
