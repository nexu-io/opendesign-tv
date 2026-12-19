import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  clearAiboomModelsCache,
  generateAiboomMedia,
  listAiboomModels,
  normalizeAiboomBaseUrl,
  testAiboomConnection,
} from '../server/providers/aiboom.ts';
import { ProviderService } from '../server/providers/store.ts';
import { MissingProviderCredentialsError } from '../server/providers/errors.ts';
import { evaluateNodeModelAvailability } from '../web/src/components/canvas/nodeModelAvailability.ts';
import { needsProviderSetupForNode, setupProvider } from '../web/src/utils/providerReadiness.ts';
import type { CanvasNode, ProviderConfig } from '../shared/types.ts';

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

test('normalizeAiboomBaseUrl strips trailing slashes and /api/v1 or /mcp suffixes', () => {
  assert.equal(normalizeAiboomBaseUrl(), 'https://aiboom.ai');
  assert.equal(normalizeAiboomBaseUrl('https://aiboom.ai/'), 'https://aiboom.ai');
  assert.equal(normalizeAiboomBaseUrl('https://aiboom.ai/api/v1/'), 'https://aiboom.ai');
  assert.equal(normalizeAiboomBaseUrl('https://aiboom.ai/mcp'), 'https://aiboom.ai');
  assert.equal(normalizeAiboomBaseUrl('https://custom.example.com/api/v1'), 'https://custom.example.com');
});

test('testAiboomConnection calls /api/v1/ping and redacts tokens on errors', async () => {
  const secret = 'mcp_0123456789abcdef0123456789abcdef';
  const calls: Array<{ url: string; auth: string | null }> = [];
  const okFetcher: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    calls.push({ url: String(input), auth: headers.get('authorization') });
    return jsonResponse({ ok: true });
  };

  const ok = await testAiboomConnection({ apiKey: secret, baseUrl: 'https://aiboom.ai/api/v1', fetcher: okFetcher });
  assert.equal(ok.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, 'https://aiboom.ai/api/v1/ping');
  assert.equal(calls[0]?.auth, `Bearer ${secret}`);

  const errFetcher: typeof fetch = async () =>
    jsonResponse({ error: { code: 'unauthorized', message: `Invalid key ${secret}` } }, 401);
  const failed = await testAiboomConnection({ apiKey: secret, fetcher: errFetcher });
  assert.equal(failed.ok, false);
  assert.equal(failed.status, 401);
  assert.ok(!failed.message?.includes(secret), 'must redact api key from error output');
});

test('listAiboomModels parses grouped catalog, classifies modalities, skips unavailable, and honors TTL/preview/forceRefresh', async () => {
  clearAiboomModelsCache();
  let fetchCount = 0;
  const fetcher: typeof fetch = async (input) => {
    fetchCount += 1;
    assert.equal(String(input), 'https://aiboom.ai/api/v1/models');
    return jsonResponse({
      models: {
        all: [
          { id: 'kling45', name: 'Kling 4.5 Preview', kind: 'video', available: true },
          { id: 'nano_banana_3', name: 'Nano Banana 3', kind: 'image', available: true },
          { id: 'suno-v6', name: 'Suno V6', kind: 'audio', available: true },
          { id: 'offline_model', name: 'Offline', kind: 'video', available: false },
        ],
        tools: [{ id: 'image_upscale', name: '4K Photo Upscale', kind: 'tool', available: true }],
      },
    });
  };

  const first = await listAiboomModels({ apiKey: 'test-key-1', fetcher });
  assert.equal(fetchCount, 1);
  assert.deepEqual(
    first.map((m) => [m.id, m.modality, m.providerKind]),
    [
      ['aiboom:kling45', 'video', 'aiboom'],
      ['aiboom:nano_banana_3', 'image', 'aiboom'],
      ['aiboom:suno-v6', 'audio', 'aiboom'],
      ['aiboom:image_upscale', 'image', 'aiboom'],
    ],
  );

  // Cached hit for same key
  const second = await listAiboomModels({ apiKey: 'test-key-1', fetcher });
  assert.equal(fetchCount, 1);
  assert.equal(second.length, 4);

  // Preview bypasses cache without overwriting
  await listAiboomModels({ apiKey: 'test-key-1', preview: true, fetcher });
  assert.equal(fetchCount, 2);

  // forceRefresh hits upstream again
  await listAiboomModels({ apiKey: 'test-key-1', forceRefresh: true, fetcher });
  assert.equal(fetchCount, 3);

  // Different key uses separate cache bucket
  await listAiboomModels({ apiKey: 'test-key-2', fetcher });
  assert.equal(fetchCount, 4);
  clearAiboomModelsCache();
});

test('generateAiboomMedia executes quote -> start -> poll and forwards canvas parameters', async () => {
  const seenRequests: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
  let polls = 0;

  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    seenRequests.push({ url, method, body });

    if (method === 'POST' && url.endsWith('/api/v1/quotes')) {
      return jsonResponse({ quoteToken: 'qt_signed_1', credits: 120, modelId: 'seedance25', refCount: 2 });
    }
    if (method === 'POST' && url.endsWith('/api/v1/generations')) {
      return jsonResponse({ jobId: 'job_abc_1', status: 'running' });
    }
    if (method === 'GET' && url.endsWith('/api/v1/generations/job_abc_1')) {
      polls += 1;
      if (polls === 1) return jsonResponse({ jobId: 'job_abc_1', status: 'running' });
      return jsonResponse({
        jobId: 'job_abc_1',
        status: 'done',
        urls: ['https://media.getaireels.com/out/video.mp4'],
      });
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  };

  const result = await generateAiboomMedia({
    apiKey: 'test-key',
    model: 'aiboom:seedance25',
    modality: 'video',
    prompt: 'Neon rain alley push-in shot',
    image: 'https://cdn.example.com/start.png',
    lastImage: 'https://cdn.example.com/end.png',
    audio: 'https://cdn.example.com/voice.mp3',
    aspectRatio: '9:16',
    resolution: '1080P',
    duration: 10,
    pollIntervalMs: 100,
    fetcher,
  });

  assert.equal(result.predictionId, 'job_abc_1');
  assert.deepEqual(result.urls, ['https://media.getaireels.com/out/video.mp4']);

  assert.deepEqual(seenRequests[0]?.body, {
    modelId: 'seedance25',
    refCount: 2,
    seconds: 10,
    aspect: '9:16',
    resolution: '1080p',
  });
  assert.deepEqual(seenRequests[1]?.body, {
    quoteToken: 'qt_signed_1',
    prompt: 'Neon rain alley push-in shot',
    imageUrls: ['https://cdn.example.com/start.png', 'https://cdn.example.com/end.png'],
    audioUrls: ['https://cdn.example.com/voice.mp3'],
  });
});

test('generateAiboomMedia extracts audio track URLs for Suno V6', async () => {
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (method === 'POST' && url.endsWith('/api/v1/quotes')) {
      return jsonResponse({ quoteToken: 'qt_audio', credits: 20, modelId: 'suno-v6', refCount: 0 });
    }
    if (method === 'POST' && url.endsWith('/api/v1/generations')) {
      return jsonResponse({
        jobId: 'job_audio_1',
        status: 'completed',
        tracks: [
          { audioUrl: 'https://media.getaireels.com/out/track1.mp3' },
          { streamAudioUrl: 'https://media.getaireels.com/out/track2.mp3' },
        ],
      });
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  };

  const result = await generateAiboomMedia({
    apiKey: 'test-key',
    model: 'aiboom:suno-v6',
    modality: 'audio',
    prompt: 'Cinematic synthwave pulse',
    fetcher,
  });
  assert.equal(result.predictionId, 'job_audio_1');
  assert.deepEqual(result.urls, [
    'https://media.getaireels.com/out/track1.mp3',
    'https://media.getaireels.com/out/track2.mp3',
  ]);
});

test('generateAiboomMedia rejects local files, Buffers, and data: URIs before calling quote', async () => {
  let called = 0;
  const fetcher: typeof fetch = async () => {
    called += 1;
    return jsonResponse({});
  };

  for (const badRef of [
    '/tmp/local-frame.png',
    'data:image/png;base64,AAAA',
    Buffer.from('png'),
  ]) {
    await assert.rejects(
      generateAiboomMedia({
        apiKey: 'test-key',
        model: 'aiboom:kling45',
        modality: 'video',
        prompt: 'Test prompt',
        image: badRef,
        fetcher,
      }),
      /public https:\/\/ URLs/,
    );
  }
  assert.equal(called, 0, 'must not call quote or spend credits on unsupported local reference media');
});

test('generateAiboomMedia handles terminal failure states, refund note, and non-JSON poll responses', async () => {
  for (const terminalState of ['failed', 'error', 'canceled', 'cancelled', 'expired']) {
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/api/v1/quotes')) {
        return jsonResponse({ quoteToken: 'qt_fail', credits: 10, modelId: 'vivix_w12', refCount: 0 });
      }
      if (init?.method === 'POST' && url.endsWith('/api/v1/generations')) {
        return jsonResponse({ jobId: 'job_fail', status: 'running' });
      }
      return jsonResponse({
        jobId: 'job_fail',
        status: terminalState,
        error: 'Upstream timeout',
        refunded: true,
      });
    };

    await assert.rejects(
      generateAiboomMedia({
        apiKey: 'test-key',
        model: 'aiboom:vivix_w12',
        modality: 'video',
        prompt: 'Test prompt',
        pollIntervalMs: 100,
        fetcher,
      }),
      /Credits were automatically refunded/,
    );
  }

  const badJsonFetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    if (init?.method === 'POST' && url.endsWith('/api/v1/quotes')) {
      return jsonResponse({ quoteToken: 'qt_bad', credits: 10, modelId: 'vivix_w12', refCount: 0 });
    }
    if (init?.method === 'POST' && url.endsWith('/api/v1/generations')) {
      return jsonResponse({ jobId: 'job_bad', status: 'running' });
    }
    return new Response('<html>502 Bad Gateway</html>', { status: 200 });
  };

  await assert.rejects(
    generateAiboomMedia({
      apiKey: 'test-key',
      model: 'aiboom:vivix_w12',
      modality: 'video',
      prompt: 'Test prompt',
      pollIntervalMs: 100,
      fetcher: badJsonFetcher,
    }),
    /non-JSON response/,
  );
});

test('ProviderService migrates older config.json cleanly and rejects text modality upfront for aiboom', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-aiboom-'));
  try {
    const configPath = path.join(dir, 'config.json');
    // Older config.json predating the aiboom provider
    await writeFile(
      configPath,
      JSON.stringify({
        providers: [
          {
            id: 'atlascloud',
            kind: 'atlascloud',
            name: 'AtlasCloud',
            enabled: true,
            baseUrl: 'https://api.atlascloud.ai',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      }),
      'utf8',
    );

    const svc = new ProviderService(configPath, undefined);
    const providers = await svc.listProviders();
    const aiboom = providers.find((p) => p.id === 'aiboom');
    assert.ok(aiboom, 'aiboom default provider must be added when upgrading from an older config.json');
    assert.equal(aiboom.kind, 'aiboom');
    assert.equal(aiboom.baseUrl, 'https://aiboom.ai');

    // Missing API key throws MissingProviderCredentialsError for aiboom: prefix
    await assert.rejects(
      svc.generateVideo({ model: 'aiboom:kling45', prompt: 'Hello' }),
      MissingProviderCredentialsError,
    );

    // Save key and verify text modality is rejected upfront before dispatch
    await svc.upsertProvider({ id: 'aiboom', kind: 'aiboom', enabled: true, apiKey: 'mcp_test_key' });
    await assert.rejects(
      svc.generateText({
        providerId: 'aiboom',
        model: 'aiboom:kling45',
        messages: [{ role: 'user', content: 'Hi' }],
      }),
      /does not support text generation/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Canvas availability and provider readiness recognize aiboom: prefix and media-only capabilities', () => {
  const providers: ProviderConfig[] = [
    {
      id: 'opendesign-account',
      kind: 'opendesign-account',
      name: 'OpenDesign',
      enabled: true,
    },
    {
      id: 'aiboom',
      kind: 'aiboom',
      name: 'aiboom',
      enabled: true,
      baseUrl: 'https://aiboom.ai',
      hasApiKey: false,
    },
  ];
  const videoNode: CanvasNode = {
    id: 'n1',
    type: 'video',
    position: { x: 0, y: 0 },
    data: { nodeType: 'video', label: 'Shot 1', status: 'idle', model: 'aiboom:kling45' },
  };
  const textNode: CanvasNode = {
    id: 'n2',
    type: 'script',
    position: { x: 0, y: 0 },
    data: { nodeType: 'script', label: 'Script', status: 'idle', prompt: 'Write a scene' },
  };
  const signedInStatus = {
    mode: 'hybrid' as const,
    signedIn: true,
    connectorInstalled: true,
    checkedAt: '2026-12-18T00:00:00.000Z',
    workspaces: [],
  };
  const signedOutStatus = {
    mode: 'byok' as const,
    signedIn: false,
    connectorInstalled: false,
    checkedAt: '2026-12-18T00:00:00.000Z',
  };

  assert.equal(setupProvider(videoNode, providers), 'aiboom');

  const unconfigured = evaluateNodeModelAvailability({
    node: videoNode,
    nodeModality: 'video',
    modelId: 'aiboom:kling45',
    models: [],
    providers,
    accountStatus: signedInStatus,
    modelsLoaded: true,
    modelsStatus: 'ready',
    modelWarnings: [],
    isZh: false,
  });
  assert.equal(unconfigured.ready, false);
  assert.ok(unconfigured.reason?.includes('aiboom'), 'unconfigured aiboom: node must blame aiboom, not atlascloud');

  const readyProviders: ProviderConfig[] = [
    {
      id: 'aiboom',
      kind: 'aiboom',
      name: 'aiboom',
      enabled: true,
      baseUrl: 'https://aiboom.ai',
      hasApiKey: true,
    },
  ];
  // Media-only aiboom satisfies video/image/audio, not script/text
  assert.equal(needsProviderSetupForNode(videoNode, signedOutStatus, readyProviders, true), false);
  assert.equal(needsProviderSetupForNode(textNode, signedOutStatus, readyProviders, true), true);
});
