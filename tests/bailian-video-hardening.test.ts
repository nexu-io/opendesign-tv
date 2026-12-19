import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { resolveMediaBinaries } from '../server/media/ffmpeg.ts';
import { generateBailianVideo, type BailianVideoOptions } from '../server/providers/bailian.ts';
import { listCompatibleModels } from '../server/providers/compatible.ts';
import { ProviderService } from '../server/providers/store.ts';
import { bailianVideoSpec, isBailianBaseUrl } from '../shared/bailian.ts';
import { requiresCompatibleKey } from '../shared/compatible-provider.ts';
import { normalizeVideoMode } from '../shared/node-validation.ts';
import { makeValidPng } from './fixtures/media.ts';

const apiBase = 'https://token-plan.cn-beijing.maas.aliyuncs.com';
const baseUrl = `${apiBase}/compatible-mode/v1`;
const key = 'sk-sp-hardening-key';
const submitUrl = `${apiBase}/api/v1/services/aigc/video-generation/video-synthesis`;
const taskUrl = `${apiBase}/api/v1/tasks/task-1`;
const clip = 'https://media.example/generated.mp4';
const mp4 = execFileSync((await resolveMediaBinaries()).ffmpeg!, [
  '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=64x64:d=1', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', '-',
]);

async function makeService(t: TestContext, options: { apiKey?: string } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-bailian-hardening-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const service = new ProviderService(path.join(root, 'config.json'));
  await service.upsertProvider({ id: 'opendesign-account', enabled: false });
  await service.upsertProvider({ id: 'atlascloud', enabled: false });
  await service.upsertProvider({
    id: 'bailian', kind: 'openai-compatible', enabled: true, baseUrl, ...(options.apiKey !== undefined ? { apiKey: options.apiKey } : { apiKey: key }),
  });
  return service;
}

test('Bailian generateVideo calls beforeDispatch before running state and submit; guards and validation can reject with 0 POSTs', async (t) => {
  const service = await makeService(t);
  const events: string[] = [];
  let submits = 0;
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    if (url === `${baseUrl}/models`) return Response.json({ data: [{ id: 'happywan' }, { id: 'happyhorse-1.1-t2v' }] });
    if (url === submitUrl && init.method === 'POST') {
      submits++;
      events.push('submit');
      return Response.json({ output: { task_id: 'task-1', task_status: 'PENDING' } });
    }
    if (url === taskUrl) return Response.json({ output: { task_id: 'task-1', task_status: 'SUCCEEDED', video_url: clip } });
    if (url === clip) return new Response(mp4, { headers: { 'content-type': 'video/mp4' } });
    throw new Error(`Unexpected fetch ${url}`);
  });

  const result = await service.generateVideo({
    model: 'happywan',
    providerId: 'bailian',
    prompt: 'fox',
    mode: 'text-to-video',
    duration: 2,
    resolution: '480p',
    beforeDispatch: async () => { events.push('guard'); },
    onQueueState: (state) => { events.push(`queue:${state.status}`); },
  });
  assert.equal(result.predictionId, 'task-1');
  assert.deepEqual(events, ['guard', 'queue:running', 'submit']);
  assert.equal(submits, 1);

  await assert.rejects(
    service.generateVideo({
      model: 'happywan',
      providerId: 'bailian',
      prompt: 'fox',
      mode: 'text-to-video',
      beforeDispatch: async () => { throw new Error('guard rejected: canvas revision changed'); },
    }),
    /guard rejected/,
  );
  assert.equal(submits, 1);

  const before = submits;
  let queueState;
  await assert.rejects(
    service.generateVideo({
      model: 'happyhorse-1.1-t2v',
      providerId: 'bailian',
      prompt: 'invalid media for a text-only model',
      mode: 'text-to-video',
      image: makeValidPng(),
      onQueueState: (state) => { queueState = state; },
    }),
    /uses text-to-video, so no media input may be supplied/,
  );
  assert.equal(submits, before);
  assert.equal(queueState, undefined);
});

test('Bailian idempotencyKey deduplicates concurrent and later retries', async (t) => {
  const service = await makeService(t);
  let submits = 0;
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    if (url === `${baseUrl}/models`) return Response.json({ data: [{ id: 'happywan' }] });
    if (url === submitUrl && init.method === 'POST') {
      submits++;
      return Response.json({ output: { task_id: 'task-1', task_status: 'PENDING' } });
    }
    if (url === taskUrl) return Response.json({ output: { task_id: 'task-1', task_status: 'SUCCEEDED', video_url: clip } });
    if (url === clip) return new Response(mp4, { headers: { 'content-type': 'video/mp4' } });
    throw new Error(`Unexpected fetch ${url}`);
  });
  const request = (idempotencyKey: string) => service.generateVideo({
    model: 'happywan', providerId: 'bailian', prompt: 'fox', mode: 'text-to-video', idempotencyKey,
  });
  const [first, second] = await Promise.all([request('idem-1'), request('idem-1')]);
  assert.equal(submits, 1);
  assert.equal(first.predictionId, 'task-1');
  assert.equal(second.predictionId, 'task-1');
  const retry = await request('idem-1');
  assert.equal(retry.predictionId, 'task-1');
  assert.equal(submits, 1);
  await request('idem-2');
  assert.equal(submits, 2);
});

test('Bailian polling retries transient network/HTTP failures, then succeeds', async (t) => {
  let submits = 0;
  let polls = 0;
  t.mock.method(globalThis, 'fetch', async (input: string | URL) => {
    const url = String(input);
    if (url === submitUrl) {
      submits++;
      return Response.json({ output: { task_id: 'task-1', task_status: 'PENDING' } });
    }
    if (url === taskUrl) {
      polls++;
      if (polls === 1) throw new Error('fetch failed: ECONNRESET');
      if (polls === 2) return Response.json({ code: 'Throttling', message: 'flow control' }, { status: 429 });
      if (polls === 3) return Response.json({ output: { task_id: 'task-1', task_status: 'SUCCEEDED', video_url: clip } });
    }
    if (url === clip) return new Response(mp4, { headers: { 'content-type': 'video/mp4' } });
    throw new Error(`Unexpected fetch ${url}`);
  });
  const result = await generateBailianVideo(
    { baseUrl, apiKey: key, model: 'happywan', prompt: 'fox', mode: 'text-to-video' },
    { pollIntervalMs: 1, retryBaseDelayMs: 1, maxWaitMs: 5_000 },
  );
  assert.equal(result.predictionId, 'task-1');
  assert.equal(submits, 1);
  assert.equal(polls, 3);
});

test('Bailian polling exhaustion includes task id; transient download failure retries', async (t) => {
  let polls = 0;
  let downloads = 0;
  t.mock.method(globalThis, 'fetch', async (input: string | URL) => {
    const url = String(input);
    if (url === submitUrl) return Response.json({ output: { task_id: 'task-1', task_status: 'PENDING' } });
    if (url === taskUrl) {
      polls++;
      if (polls <= 2) return Response.json({ code: 'Throttling', message: 'flow control' }, { status: 503 });
      return Response.json({ output: { task_id: 'task-1', task_status: 'SUCCEEDED', video_url: clip } });
    }
    if (url === clip) {
      downloads++;
      if (downloads === 1) return new Response('bad gateway', { status: 503 });
      return new Response(mp4, { headers: { 'content-type': 'video/mp4' } });
    }
    throw new Error(`Unexpected fetch ${url}`);
  });
  const result = await generateBailianVideo(
    { baseUrl, apiKey: key, model: 'happywan', prompt: 'fox', mode: 'text-to-video' },
    { pollIntervalMs: 1, retryBaseDelayMs: 1, maxWaitMs: 5_000, maxDownloadAttempts: 3 },
  );
  assert.equal(result.predictionId, 'task-1');
  assert.equal(polls, 3);
  assert.equal(downloads, 2);

  polls = 100;
  t.mock.method(globalThis, 'fetch', async (input: string | URL) => {
    const url = String(input);
    if (url === submitUrl) return Response.json({ output: { task_id: 'task-1', task_status: 'PENDING' } });
    if (url === taskUrl) return Response.json({ code: 'Throttling', message: 'flow control' }, { status: 503 });
    throw new Error(`Unexpected fetch ${url}`);
  });
  await assert.rejects(
    generateBailianVideo(
      { baseUrl, apiKey: key, model: 'happywan', prompt: 'fox', mode: 'text-to-video' },
      { pollIntervalMs: 1, retryBaseDelayMs: 1, maxWaitMs: 10 },
    ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /task-1/);
      return true;
    },
  );
});

test('Bailian abort error keeps the remote task id', async (t) => {
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', async (input: string | URL) => {
    const url = String(input);
    if (url === submitUrl) return Response.json({ output: { task_id: 'task-1', task_status: 'PENDING' } });
    if (url === taskUrl) return Response.json({ output: { task_id: 'task-1', task_status: 'PENDING' } });
    throw new Error(`Unexpected fetch ${url}`);
  });
  await assert.rejects(
    generateBailianVideo(
      {
        baseUrl, apiKey: key, model: 'happywan', prompt: 'fox', mode: 'text-to-video', signal: controller.signal,
        onProgress: (status) => { if (status === 'pending') controller.abort(); },
      },
      { pollIntervalMs: 1, retryBaseDelayMs: 1, maxWaitMs: 5_000 },
    ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.name, 'AbortError');
      assert.match(error.message, /task-1/);
      assert.equal((error as Error & { taskId?: string }).taskId, 'task-1');
      return true;
    },
  );
});

test('Bailian payload fixes: audio flag, defaults, last-frame-only, ratios, seed scope', async (t) => {
  const bodies: Array<Record<string, any>> = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    if (url === submitUrl) {
      bodies.push(JSON.parse(String(init.body)));
      return Response.json({ output: { task_id: 'task-1', task_status: 'PENDING' } });
    }
    if (url === taskUrl) return Response.json({ output: { task_id: 'task-1', task_status: 'SUCCEEDED', video_url: clip } });
    if (url === clip) return new Response(mp4, { headers: { 'content-type': 'video/mp4' } });
    throw new Error(`Unexpected fetch ${url}`);
  });
  const run = (
    opts: Omit<BailianVideoOptions, 'baseUrl' | 'apiKey' | 'prompt'> & Partial<Pick<BailianVideoOptions, 'prompt'>>,
  ) => generateBailianVideo({ baseUrl, apiKey: key, prompt: 'fox', ...opts });

  await run({ model: 'happywan', mode: 'text-to-video', generateAudio: false, duration: 2, resolution: '480p', aspectRatio: '16:9' });
  assert.deepEqual(bodies.at(-1)?.parameters, {
    reference_task_type: 'auto', resolution: '480P', ratio: '16:9', duration: 2, audio: false, watermark: false,
  });

  await run({ model: 'happywan', mode: 'reference-to-video', referenceImages: [makeValidPng()], generateAudio: false, aspectRatio: '16:9' });
  assert.equal(bodies.at(-1)?.parameters.reference_task_type, 'reference');
  assert.equal(bodies.at(-1)?.parameters.audio, false);

  await run({ model: 'happywan', mode: 'text-to-video' });
  assert.equal(bodies.at(-1)?.parameters.resolution, '1080P');
  assert.equal(bodies.at(-1)?.parameters.duration, 5);

  await run({ model: 'happywan', mode: 'first-last-frame', lastImage: makeValidPng(0, 255, 0) });
  assert.deepEqual(bodies.at(-1)?.input.media.map((entry: { type: string }) => entry.type), ['last_frame']);
  assert.equal(bodies.at(-1)?.parameters.reference_task_type, 'auto');

  await run({ model: 'happyhorse-1.1-t2v', mode: 'text-to-video', aspectRatio: '4:5', extraParams: { seed: 42 } });
  assert.equal(bodies.at(-1)?.parameters.ratio, '4:5');
  assert.equal(bodies.at(-1)?.parameters.seed, 42);

  await run({ model: 'wan3.0-video', mode: 'text-to-video', aspectRatio: '21:9' });
  assert.equal(bodies.at(-1)?.parameters.ratio, '21:9');

  await run({ model: 'happywan', mode: 'text-to-video', extraParams: { seed: 42 } });
  assert.equal(bodies.at(-1)?.parameters.seed, undefined);
});

test('Bailian model metadata follows docs and does not fabricate models or resolutions', () => {
  assert.deepEqual(bailianVideoSpec('happyhorse-1.0-r2v')?.resolutions, ['720p', '1080p']);
  assert.equal(bailianVideoSpec('happywan-t2v'), undefined);
  assert.equal(bailianVideoSpec('happywan-ref'), undefined);
  assert.equal(bailianVideoSpec('happywan-prime')?.id, 'happywan-prime');
  assert.ok(bailianVideoSpec('happyhorse-1.1-t2v')?.aspectRatios.includes('4:5'));
  assert.ok(bailianVideoSpec('happyhorse-1.1-r2v')?.aspectRatios.includes('9:21'));
  const happywan = bailianVideoSpec('happywan');
  assert.deepEqual(happywan?.supportedModes, ['text-to-video', 'image-to-video', 'first-last-frame', 'reference-to-video']);
  assert.equal(happywan?.defaultResolution, '1080p');
  assert.equal(normalizeVideoMode(undefined, 'happywan'), 'text-to-video');
  assert.equal(normalizeVideoMode('first-last-frame', 'wan2.7-i2v'), 'first-last-frame');
  assert.equal(isBailianBaseUrl('https://coding.dashscope.aliyuncs.com/v1'), false);
  assert.equal(requiresCompatibleKey('bailian', baseUrl), true);
});

test('Bailian catalog marks seeded video models unavailable when /models rejects auth; keyless provider requires key', async (t) => {
  const service = await makeService(t, { apiKey: '' });
  const providers = await service.listProviders();
  const bailian = providers.find((p) => p.id === 'bailian');
  assert.equal(bailian && requiresCompatibleKey(bailian.id, bailian.baseUrl ?? ''), true);

  t.mock.method(globalThis, 'fetch', async (input: string | URL) => {
    const url = String(input);
    if (url === `${baseUrl}/models`) return Response.json({ code: 'InvalidApiKey', message: 'bad key' }, { status: 401 });
    throw new Error(`Unexpected fetch ${url}`);
  });
  const models = await listCompatibleModels({ providerId: 'bailian-401', baseUrl, apiKey: 'bad-key', forceRefresh: true });
  for (const id of ['happywan', 'happyhorse-1.1-t2v', 'wan3.0-video']) {
    const model = models.find((entry) => entry.id === id);
    assert.equal(model?.available, false, `${id} should be unavailable after 401`);
    assert.match(model?.disabledReason ?? '', /401/);
  }
});
