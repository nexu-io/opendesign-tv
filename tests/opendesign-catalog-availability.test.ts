import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import puppeteer from 'puppeteer-core';
import { createServer as createStudio } from '../server/index.ts';
import type { CanvasNode } from '../shared/types.ts';
import { NodeValidationError } from '../server/workflows/executor.ts';
import { isModelAvailable, matchOpenDesignModel } from '../shared/model-capabilities.ts';
import { createLink } from '../server/agent-models/link.ts';
import {
  clearOpenDesignCaches,
  generateOpenDesignAudio,
  generateOpenDesignImage,
  generateOpenDesignVideo,
  normalizeOpenDesignRow,
} from '../server/providers/opendesign.ts';
import {
  loadLocalEnvOnce,
  MissingProviderCredentialsError,
  ModelUnavailableError,
  ProviderService,
} from '../server/providers/store.ts';

interface MockMediaRow {
  model: string;
  kind: string;
  display_name?: string;
  enabled?: boolean;
  available?: boolean;
  status?: string;
  disabled_reason?: string;
  capabilities?: Record<string, unknown>;
}

interface MockLinkRow {
  id: string;
  name?: string;
  default?: boolean;
  enabled?: boolean;
  available?: boolean;
  status?: string;
  disabled_reason?: string;
  architecture?: {
    input_modalities?: string[];
    output_modalities?: string[];
  };
}

async function createCatalogFixture(t: TestContext) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'opentv-od-catalog-'));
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
  const state: {
    mediaStatus: number;
    linkStatus: number;
    mediaModels: MockMediaRow[];
    linkModels: MockLinkRow[];
    chatModelsCalled: string[];
    requests: string[];
    uploads: Map<string, string>;
    videoTasks: Array<{ model: string; images?: Array<{ asset_id: string; role: string }> }>;
  } = {
    mediaStatus: 200,
    linkStatus: 200,
    mediaModels: [
      {
        model: 'magi-2',
        kind: 'video',
        display_name: 'Magi-2',
        enabled: true,
        capabilities: {
          durations: { values: [5, 10], default: 5 },
          resolutions: { values: ['1080p'], default: '1080p' },
        },
      },
      {
        model: 'nano-banana-3',
        kind: 'image',
        display_name: 'Nano Banana 3',
        enabled: false,
        disabled_reason: 'Requires Pro plan',
      },
      {
        model: 'elevenlabs-v3',
        kind: 'audio_speech',
        display_name: 'ElevenLabs V3',
        enabled: false,
      },
    ],
    linkModels: [
      {
        id: 'claude-opus-4.8',
        name: 'Claude Opus 4.8',
        default: true,
        enabled: false,
        disabled_reason: 'Pro plan required',
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      },
      {
        id: 'deepseek-v4.1-flash',
        name: 'DeepSeek V4.1 Flash',
        default: true,
        enabled: true,
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      },
      {
        id: 'glm-5.4',
        name: 'GLM 5.4',
        enabled: true,
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      },
      {
        id: 'magi-2',
        name: 'Magi-2',
        enabled: true,
        architecture: { input_modalities: ['text', 'image'], output_modalities: ['video'] },
      },
      {
        id: 'happywan-lite',
        name: 'HappyWan Lite',
        enabled: true,
        architecture: { input_modalities: ['text', 'image'], output_modalities: ['video'] },
      },
      {
        id: 'nano-banana-3-lite',
        name: 'Nano Banana 3 Lite',
        enabled: true,
        architecture: { input_modalities: ['text'], output_modalities: ['image'] },
      },
    ],
    chatModelsCalled: [],
    requests: [],
    uploads: new Map(),
    videoTasks: [],
  };

  const upstream = createServer(async (req, res) => {
    const json = (body: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const bearer = req.headers.authorization;
    state.requests.push(`${req.method} ${req.url}`);
    if (req.method === 'POST' && req.url === '/api/v1/media/uploads') {
      const assetId = randomUUID();
      return json({ asset_id: assetId, upload_url: `${apiUrl}/storage/${assetId}` });
    }
    if (req.method === 'PUT' && req.url?.startsWith('/storage/')) {
      let content = '';
      for await (const chunk of req) content += chunk;
      state.uploads.set(req.url.slice('/storage/'.length), content);
      return json({});
    }
    if (req.url?.endsWith('/commit')) return json({});
    if (req.method === 'POST' && req.url === '/api/v1/media/videos/tasks') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      state.videoTasks.push(JSON.parse(raw));
      return json({ task_id: 'video-1' });
    }
    if (req.url === '/api/v1/media/videos/tasks/video-1') return json({ status: 'succeeded' });
    if (req.url === '/api/v1/media/videos/tasks/video-1/content') return res.end('mock-video');
    if (req.url === '/atlas/api/v1/models') {
      return json({ data: [] });
    }
    if (req.url === '/api/v1/media/models?include_audio=true') {
      if (bearer !== `Bearer ${controlKey}`) return json({ error: 'unauthorized' }, 401);
      if (state.mediaStatus !== 200) return json({ error: 'upstream_media_error' }, state.mediaStatus);
      return json({ models: state.mediaModels });
    }
    if (req.url === '/link/v1/models') {
      if (bearer !== `Bearer ${runtimeKey}`) return json({ error: 'unauthorized' }, 401);
      if (state.linkStatus !== 200) return json({ error: { message: 'private link diagnostic' } }, state.linkStatus);
      return json({ data: state.linkModels });
    }
    if (req.url === '/link/v1/chat/completions') {
      if (bearer !== `Bearer ${runtimeKey}`) return json({ error: 'unauthorized' }, 401);
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw) as { model?: string };
      if (body.model) state.chatModelsCalled.push(body.model);
      return json({
        choices: [{ message: { content: `ok:${body.model ?? ''}` } }],
      });
    }
    return json({ error: 'not found' }, 404);
  });

  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const address = upstream.address();
  assert.ok(address && typeof address === 'object');
  const apiUrl = `http://127.0.0.1:${address.port}`;

  const signIn = async (opts: { withRuntimeKey?: boolean } = {}) => {
    const withRuntimeKey = opts.withRuntimeKey ?? true;
    const prod = {
      apiUrl,
      linkUrl: `${apiUrl}/link`,
      controlKey,
      ...(withRuntimeKey ? { runtimeKey } : {}),
      user: { id: 'go-user-1', email: 'go-tester@example.com', name: 'Go Tester' },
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

  return { home, apiUrl, state, providers, signIn, signOut };
}

test('OPEND-7114 / OPEND-7117: video roles from canvas through OpenDesign HTTP', async (t) => {
  const { home, providers, state, signIn } = await createCatalogFixture(t);
  state.mediaModels.push({ model: 'happywan', kind: 'video', capabilities: { max_input_images: 50 } });
  await signIn();
  const studio = await createStudio({
    projectsDir: path.join(home, 'projects'),
    configPath: providers.configPath,
    templatesPath: path.join(home, 'templates.json'),
    enableWatcher: false,
    writeRuntimeState: false,
  });
  t.after(() => studio.close());
  const { store, executor } = studio;
  const { project, canvas } = await store.createProject({ name: 'Video image roles' });
  const saveImage = (name: string) => store.saveAssetBuffer(project.id, {
    buffer: Buffer.from(name), filename: `${name}.png`, kind: 'image', category: 'image',
  });
  const first = await saveImage('person');
  const second = await saveImage('bridge');
  await store.updateProject(project.id, {
    entities: [{ id: 'actor', name: 'Actor', kind: 'character', description: '', visualPrompt: '', refAssetPath: second.relativePath }],
  });
  const setup = async (model: string, mode: string, count = 2, locked = false) => {
    const sources: CanvasNode[] = [first, second].slice(0, count).map((asset, index) => ({
      id: asset.id, position: { x: 0, y: 300 * index }, type: 'image',
      data: { nodeType: 'image', label: asset.name, status: 'completed', outputAssets: [asset], prompt: 'source' },
    }));
    await store.updateCanvas(project.id, canvas.id, {
      nodes: [...sources, {
        id: 'video', type: 'video', position: { x: 500, y: 0 },
        data: { nodeType: 'video', status: 'idle', label: 'Video', model: `opendesign:${model}`, mode, prompt: 'walk' },
      }],
      edges: sources.map(({ id }) => ({ id: `edge-${id}`, source: id, target: 'video' })),
      consistencyLock: { locked, characterIds: locked ? ['actor'] : [] },
    });
    state.requests.length = 0;
    state.uploads.clear();
    state.videoTasks.length = 0;
  };
  const run = () => executor.runNode(project.id, canvas.id, 'video');
  await t.test('direct provider rejects distinct references even without a cached catalog', async () => {
    state.requests.length = 0;
    await assert.rejects(() => generateOpenDesignVideo({
      model: 'opendesign:happywan', prompt: 'walk', image: Buffer.from('frame'),
      referenceImages: [Buffer.from('frame'), Buffer.from('bridge')],
    }), /HappyWan.*首帧.*参考图/);
    assert.deepEqual(state.requests, []);
  });
  await t.test('single-image adapters keep one reference and reject multiple before submission', async (context) => {
    for (const [kind, field] of [['fal', 'image_url'], ['wavespeed', 'image'], ['local-video', 'input_reference']] as const) {
      const provider = { id: kind, name: kind, kind, enabled: true, apiKey: 'mock', notes: 'engine=sglang' };
      const model = { id: `${kind}:video` };
      context.mock.method(providers, 'resolveModel', async () => ({ provider, model }));
      const bodies: Record<string, string>[] = [];
      context.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
        bodies.push(JSON.parse(String(options.body)));
        return new Response('{}', { status: 400 });
      });
      const request = { mode: 'reference-to-video', prompt: 'walk', referenceImages: [Buffer.from('scene')] };
      await assert.rejects(() => providers.generateVideo(request), /400/);
      assert.match(bodies[0][field], /c2NlbmU=/);
      await assert.rejects(() => providers.generateVideo({
        ...request, referenceImages: [...request.referenceImages, Buffer.from('actor')],
      }), /一张参考图/);
      assert.equal(bodies.length, 1);
      context.mock.restoreAll();
    }
    for (const engine of ['comfyui', 'freevideo']) {
      const provider = { kind: 'local-video', notes: `engine=${engine}` };
      context.mock.method(providers, 'resolveModel', async () => ({ provider, model: { id: 'local/minimax-h3-ref2va' } }));
      context.mock.method(globalThis, 'fetch', () => assert.fail('must reject before uploading'));
      await assert.rejects(() => providers.generateVideo({
        mode: 'reference-to-video', prompt: 'walk', referenceImages: [Buffer.from('one'), Buffer.from('two')],
      }), /一张参考图/);
      context.mock.restoreAll();
    }
  });
  await t.test('AtlasCloud reference mode never falls back to start and end URLs', async (context) => {
    const model = { id: 'test/atlas-multi-reference' };
    const provider = { kind: 'atlascloud', apiKey: 'mock' };
    context.mock.method(providers, 'resolveModel', async () => ({ provider, model }));
    const bodies: Record<string, string[]>[] = [];
    context.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
      if (options.method === 'POST') {
        bodies.push(JSON.parse(String(options.body)));
        return new Response('{}', { status: 400 });
      }
      return Response.json(url.endsWith('.json')
        ? { properties: { start_image_url: {}, end_image_url: {}, reference_images: {} } } : { data: [] });
    });
    await assert.rejects(() => providers.generateVideo({
      mode: 'reference_to_video', prompt: 'walk', referenceImages: [Buffer.from('one'), Buffer.from('two')],
    }), /400/);
    assert.equal(bodies[0].reference_images.length, 2);
    assert.equal(bodies[0].start_image_url, undefined);
    assert.equal(bodies[0].end_image_url, undefined);
  });
  for (const locked of [false, true]) {
    await t.test(`HappyWan rejects ${locked ? 'consistency' : 'upstream'} references locally`, async () => {
      await setup('happywan', 'image-to-video', locked ? 1 : 2, locked);
      await assert.rejects(run, (error) => {
        assert.ok(error instanceof NodeValidationError);
        assert.match(error.message, /HappyWan.*首帧.*参考图.*角色一致性.*Magi-2/);
        return true;
      });
      assert.deepEqual(state.requests, []);
    });
  }
  await t.test('workflow preflight catches planned images before generating upstream nodes', async () => {
    await setup('happywan', 'image-to-video');
    await assert.rejects(() => executor.runWorkflow(project.id, canvas.id), /HappyWan.*首帧.*参考图/);
    assert.deepEqual(state.requests, []);
  });
  await t.test('a single-image model rejects extra references before uploading', async () => {
    state.mediaModels.push({ model: 'single', kind: 'video', capabilities: { max_input_images: 1 } });
    await providers.listModels({ providerId: 'opendesign-account', refresh: true });
    state.requests.length = 0;
    await assert.rejects(() => generateOpenDesignVideo({
      model: 'opendesign:single', prompt: 'walk', image: Buffer.from('frame'),
      referenceImages: [Buffer.from('extra')],
    }), /single.*首帧.*参考图/);
    await assert.rejects(() => generateOpenDesignVideo({
      model: 'opendesign:single', prompt: 'walk', referenceImages: [Buffer.from('one'), Buffer.from('two')],
    }), /最多支持 1 张/);
    assert.deepEqual(state.requests, []);
  });
  for (const [model, mode, expected] of [
    ['magi-2', 'reference-to-video', ['reference', 'reference']],
    ['happywan', 'image-to-video', ['first_frame']],
    ['magi-2', 'first-last-frame', ['first_frame', 'last_frame']],
    ['magi-2', 'text-to-video', []],
  ] as const) {
    await t.test(`${model} ${mode} submits only the intended inputs`, async () => {
      await setup(model, mode, expected.length || 2);
      const result = await run();
      assert.equal(result.job.status, 'completed', result.job.error);
      assert.equal(state.videoTasks.length, 1);
      assert.equal(state.videoTasks[0].model, model);
      assert.equal(state.uploads.size, expected.length);
      const images = state.videoTasks[0].images ?? [];
      assert.deepEqual(images.map((image) => image.role), expected);
      assert.deepEqual(images.map((image) => state.uploads.get(image.asset_id)), ['person', 'bridge'].slice(0, expected.length));
    });
  }
});

test('normalizeOpenDesignRow retains unavailable media models with available=false and disabledReason', () => {
  const disabledByFlag = normalizeOpenDesignRow({
    model: 'nano-banana-3',
    kind: 'image',
    display_name: 'Nano Banana 3',
    enabled: false,
    disabled_reason: 'Requires Pro plan',
  });
  assert.ok(disabledByFlag);
  assert.equal(disabledByFlag.id, 'opendesign:nano-banana-3');
  assert.equal(disabledByFlag.modality, 'image');
  assert.equal(disabledByFlag.available, false);
  assert.equal(disabledByFlag.disabledReason, 'Requires Pro plan');
  assert.equal(isModelAvailable(disabledByFlag), false);

  const disabledByStatus = normalizeOpenDesignRow({
    model: 'seedream-5.5',
    kind: 'image',
    status: 'restricted',
    unavailable_reason: 'Plan upgrade needed',
  });
  assert.ok(disabledByStatus);
  assert.equal(disabledByStatus.available, false);
  assert.equal(disabledByStatus.disabledReason, 'Plan upgrade needed');

  const enabledRow = normalizeOpenDesignRow({
    model: 'magi-2',
    kind: 'video',
    display_name: 'Magi-2',
    enabled: true,
  });
  assert.ok(enabledRow);
  assert.equal(enabledRow.available, undefined);
  assert.equal(isModelAvailable(enabledRow), true);

  assert.equal(normalizeOpenDesignRow({ model: 'tripo-3.0', kind: '3d_generations' }), null);
});

test('Go catalog filters non-text Link models, prevents Magi-2 duplicates across refreshes, and passes through disabled flags', async (t) => {
  const { providers, state, signIn } = await createCatalogFixture(t);
  await signIn();

  const first = await providers.listModelsWithWarnings({ providerId: 'opendesign-account', refresh: true });
  assert.equal(first.warnings.length, 0);

  const byId = new Map(first.models.map((m) => [m.id, m]));
  assert.equal(first.models.filter((m) => m.id === 'opendesign:magi-2').length, 1);
  assert.equal(byId.get('opendesign:magi-2')?.modality, 'video');
  assert.equal(isModelAvailable(byId.get('opendesign:magi-2')), true);

  // Disabled media and text models are preserved with available: false.
  assert.equal(byId.get('opendesign:nano-banana-3')?.modality, 'image');
  assert.equal(byId.get('opendesign:nano-banana-3')?.available, false);
  assert.equal(byId.get('opendesign:nano-banana-3')?.disabledReason, 'Requires Pro plan');
  assert.equal(byId.get('opendesign:elevenlabs-v3')?.modality, 'audio');
  assert.equal(byId.get('opendesign:elevenlabs-v3')?.available, false);
  assert.equal(byId.get('opendesign:claude-opus-4.8')?.modality, 'text');
  assert.equal(byId.get('opendesign:claude-opus-4.8')?.available, false);
  assert.equal(byId.get('opendesign:claude-opus-4.8')?.isDefault, undefined);

  // Non-text Link entries never leak into text modality.
  assert.equal(byId.has('opendesign:happywan-lite'), false);
  assert.equal(byId.has('opendesign:nano-banana-3-lite'), false);

  // Agent-models CLI catalog only offers enabled text models (no disabled, status=restricted, or video/image models).
  state.linkModels.push({
    id: 'restricted-llm',
    name: 'Restricted LLM',
    enabled: true,
    status: 'restricted',
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  });
  clearOpenDesignCaches();
  const cliCatalog = await createLink().load('codex');
  assert.deepEqual(
    cliCatalog.models.map((m) => m.id),
    ['deepseek-v4.1-flash', 'glm-5.4'],
  );
  state.linkModels.pop();
  clearOpenDesignCaches();

  // Explicit modality=text query excludes Magi-2 even when Link omits architecture metadata.
  state.linkModels = [
    ...state.linkModels.filter((m) => m.id !== 'magi-2'),
    { id: 'magi-2', name: 'Magi-2', enabled: true },
  ];
  const textOnly = await providers.listModels({
    providerId: 'opendesign-account',
    modality: 'text',
    refresh: true,
  });
  assert.deepEqual(
    textOnly.map((m) => m.id).sort(),
    ['opendesign:claude-opus-4.8', 'opendesign:deepseek-v4.1-flash', 'opendesign:glm-5.4'],
  );

  // Repeated refresh does not duplicate Magi-2.
  const second = await providers.listModels({ providerId: 'opendesign-account', refresh: true });
  assert.equal(second.filter((m) => m.id === 'opendesign:magi-2').length, 1);
  assert.equal(second.length, 6);
});

test('routing and fallback skip unavailable models, reject explicit disabled requests, and recover from stale defaults', async (t) => {
  const { providers, state, signIn } = await createCatalogFixture(t);
  await signIn();

  // Auto-selection skips disabled claude-opus-4.8 even though it is listed first with default: true.
  const autoText = await providers.resolveModel(undefined, 'text');
  assert.equal(autoText.provider.kind, 'opendesign-account');
  assert.equal(autoText.model.id, 'opendesign:deepseek-v4.1-flash');

  // Explicit request for a disabled text or media model is rejected, even with mismatched providerId.
  await assert.rejects(
    () => providers.resolveModel('opendesign:claude-opus-4.8', 'text'),
    (err: unknown) => err instanceof ModelUnavailableError && err.modelId === 'opendesign:claude-opus-4.8',
  );
  await assert.rejects(
    () => providers.resolveModel('opendesign:nano-banana-3', 'image'),
    (err: unknown) => err instanceof ModelUnavailableError && err.modelId === 'opendesign:nano-banana-3',
  );
  await assert.rejects(
    () => providers.resolveModel('opendesign:nano-banana-3', 'image', 'atlascloud'),
    (err: unknown) => err instanceof ModelUnavailableError && err.modelId === 'opendesign:nano-banana-3',
  );

  // Cold-start text fallback ignores untyped media IDs like magi-2.
  state.linkModels = [
    { id: 'magi-2', name: 'Magi-2', enabled: true },
    { id: 'glm-5.4', name: 'GLM 5.4', enabled: true },
  ];
  clearOpenDesignCaches();
  const coldStartText = await providers.resolveModel(undefined, 'text');
  assert.equal(coldStartText.model.id, 'opendesign:glm-5.4');

  // Restore full Link models for remaining assertions.
  state.linkModels = [
    {
      id: 'claude-opus-4.8',
      name: 'Claude Opus 4.8',
      default: true,
      enabled: false,
      disabled_reason: 'Pro plan required',
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    },
    {
      id: 'deepseek-v4.1-flash',
      name: 'DeepSeek V4.1 Flash',
      default: true,
      enabled: true,
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    },
    {
      id: 'glm-5.4',
      name: 'GLM 5.4',
      enabled: true,
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    },
  ];
  clearOpenDesignCaches();

  // Curated template mapping never matches a disabled OpenDesign model.
  const allOd = await providers.listModels({ providerId: 'opendesign-account' });
  assert.equal(
    matchOpenDesignModel('google/nano-banana-3/text-to-image', 'google/nano-banana-3/text-to-image', 'image', allOd),
    undefined,
  );
  await assert.rejects(
    () => providers.resolveModel('google/nano-banana-3/text-to-image', 'image'),
    (err: unknown) => err instanceof ModelUnavailableError && err.modelId === 'opendesign:nano-banana-3',
  );

  // Explicit request for an OpenDesign model under the wrong modality is rejected.
  await assert.rejects(
    () => providers.resolveModel('opendesign:glm-5.4', 'image'),
    /Invalid model modality/,
  );

  // When only disabled OpenDesign text models exist, explicit non-prefixed request returns ModelUnavailableError (not generic 500).
  state.linkModels = [
    {
      id: 'claude-opus-4.8',
      name: 'Claude Opus 4.8',
      enabled: false,
      disabled_reason: 'Pro plan required',
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    },
  ];
  clearOpenDesignCaches();
  await assert.rejects(
    () => providers.resolveModel('claude-opus-4.8', 'text'),
    (err: unknown) => err instanceof ModelUnavailableError && err.modelId === 'opendesign:claude-opus-4.8',
  );

  // Restore full Link models for remaining assertions.
  state.linkModels = [
    {
      id: 'claude-opus-4.8',
      name: 'Claude Opus 4.8',
      default: true,
      enabled: false,
      disabled_reason: 'Pro plan required',
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    },
    {
      id: 'deepseek-v4.1-flash',
      name: 'DeepSeek V4.1 Flash',
      default: true,
      enabled: true,
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    },
    {
      id: 'glm-5.4',
      name: 'GLM 5.4',
      enabled: true,
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    },
  ];
  clearOpenDesignCaches();

  // Stale saved default that later became disabled falls back cleanly on implicit generateText (with or without providerId).
  await providers.updateUserSettings({ defaultModels: { text: 'opendesign:claude-opus-4.8' } });
  const textResult = await providers.generateText({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(textResult.modelId, 'opendesign:deepseek-v4.1-flash');
  const pinnedFallback = await providers.generateText({
    providerId: 'opendesign-account',
    messages: [{ role: 'user', content: 'hi again' }],
  });
  assert.equal(pinnedFallback.modelId, 'opendesign:deepseek-v4.1-flash');
  assert.deepEqual(state.chatModelsCalled, ['deepseek-v4.1-flash', 'deepseek-v4.1-flash']);
});

test('signed-out OpenDesign media and disabled providers report missing credentials', async (t) => {
  const { providers, signOut } = await createCatalogFixture(t);
  await signOut();
  for (const generate of [generateOpenDesignImage, generateOpenDesignVideo, generateOpenDesignAudio]) {
    await assert.rejects(generate({ model: 'opendesign:test', prompt: 'test' }), {
      name: 'MissingProviderCredentialsError',
    });
  }
  const disabled = (await providers.listProviders()).map((p) => ({ ...p, enabled: false }));
  await writeFile(providers.configPath, JSON.stringify({ providers: disabled }));
  await assert.rejects(providers.resolveModel('opendesign:test', 'image'), MissingProviderCredentialsError);
  await assert.rejects(providers.resolveModel('opendesign:test', 'text'), MissingProviderCredentialsError);
});

test('missing runtimeKey and Link failures emit safe warnings while preserving media models and signed-out silence', async (t) => {
  const { providers, state, signIn, signOut } = await createCatalogFixture(t);

  // Signed out -> empty models, zero warnings.
  await signOut();
  const signedOut = await providers.listModelsWithWarnings({ providerId: 'opendesign-account', refresh: true });
  assert.deepEqual(signedOut.models, []);
  assert.deepEqual(signedOut.warnings, []);

  // Signed in without runtimeKey -> media models still load, missing_runtime_key warning emitted.
  await signIn({ withRuntimeKey: false });
  const missingKey = await providers.listModelsWithWarnings({ providerId: 'opendesign-account', refresh: true });
  assert.ok(missingKey.models.some((m) => m.id === 'opendesign:magi-2' && m.modality === 'video'));
  assert.equal(missingKey.models.filter((m) => m.modality === 'text').length, 0);
  assert.equal(missingKey.warnings.length, 1);
  assert.equal(missingKey.warnings[0].code, 'missing_runtime_key');

  // Signed in with runtimeKey, Link 503 -> media models preserved, sanitized text_catalog_failed warning emitted.
  await signIn({ withRuntimeKey: true });
  state.linkStatus = 503;
  const linkFailed = await providers.listModelsWithWarnings({ providerId: 'opendesign-account', refresh: true });
  assert.ok(linkFailed.models.some((m) => m.id === 'opendesign:magi-2'));
  assert.equal(linkFailed.warnings.length, 1);
  assert.equal(linkFailed.warnings[0].code, 'text_catalog_failed');
  assert.doesNotMatch(linkFailed.warnings[0].message, /private link diagnostic/);

  // Signed in with runtimeKey, media catalog 503 -> untyped Link entries fail closed and text-only query surfaces media_catalog_failed warning.
  state.linkStatus = 200;
  state.mediaStatus = 503;
  state.linkModels = [
    { id: 'magi-2', name: 'Magi-2', enabled: true },
    {
      id: 'deepseek-v4.1-flash',
      name: 'DeepSeek V4.1 Flash',
      enabled: true,
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    },
  ];
  clearOpenDesignCaches();
  const degradedText = await providers.listModelsWithWarnings({
    providerId: 'opendesign-account',
    modality: 'text',
    refresh: true,
  });
  assert.deepEqual(
    degradedText.models.map((m) => m.id),
    ['opendesign:deepseek-v4.1-flash'],
  );
  assert.ok(degradedText.warnings.some((w) => w.code === 'media_catalog_failed'));
});

test('Settings API rejects disabled default models and persists valid OpenDesign defaults', async (t) => {
  const { home, providers, signIn } = await createCatalogFixture(t);
  await signIn();
  const studio = await createStudio({
    projectsDir: path.join(home, 'projects'),
    configPath: providers.configPath,
    templatesPath: path.join(home, 'templates.json'),
    enableWatcher: false,
    writeRuntimeState: false,
  });
  t.after(() => studio.close());
  const { url } = await studio.listen(0, '127.0.0.1');

  // Persisted stale disabled image default must NOT deadlock updating the text default.
  await providers.updateUserSettings({ defaultModels: { image: 'opendesign:nano-banana-3' } });

  const badRes = await fetch(`${url}/api/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ defaultModels: { text: 'opendesign:claude-opus-4.8' } }),
  });
  assert.equal(badRes.status, 400);

  const wrongModalityRes = await fetch(`${url}/api/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ defaultModels: { image: 'opendesign:glm-5.4' } }),
  });
  assert.equal(wrongModalityRes.status, 400);

  const okRes = await fetch(`${url}/api/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      defaultModels: { text: 'opendesign:glm-5.4', image: 'opendesign:nano-banana-3' },
    }),
  });
  assert.equal(okRes.status, 200);

  const reloaded = (await (await fetch(`${url}/api/settings`)).json()) as {
    settings: { defaultModels?: { text?: string } };
  };
  assert.equal(reloaded.settings.defaultModels?.text, 'opendesign:glm-5.4');
});

test('headless browser verifies greyed-out disabled models, modality counts, default persistence across reload, and missing runtimeKey warning', async (t) => {
  const executablePath = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const captureDir = process.env.OPENTV_CAPTURE_DIR;
  if (!existsSync(executablePath) || !existsSync('web/dist/index.html')) {
    return t.skip('Requires npm run build and local Chrome');
  }

  const { home, providers, signIn } = await createCatalogFixture(t);
  await signIn();
  const studio = await createStudio({
    projectsDir: path.join(home, 'projects'),
    configPath: providers.configPath,
    templatesPath: path.join(home, 'templates.json'),
    enableWatcher: false,
    writeRuntimeState: false,
  });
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
  await page.setViewport({ width: 1360, height: 860 });
  page.setDefaultTimeout(10_000);

  const capture = async (name: string) => {
    if (!captureDir) return;
    await mkdir(captureDir, { recursive: true });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.screenshot({ path: path.join(captureDir, `${name}.png`) });
  };

  // 1. Open Settings -> Model Providers (OpenDesign is selected by default).
  await page.goto(`${url}/settings/providers`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-model-id="opendesign:deepseek-v4.1-flash"]');
  await page.waitForSelector('[data-model-id="opendesign:claude-opus-4.8"][data-available="false"]');
  await page.waitForSelector('[data-model-id="opendesign:nano-banana-3"][data-available="false"]');

  // Verify Magi-2 appears once and disabled rows have disabled "Set default" buttons.
  const initialCheck = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>('.otv-sc-model-row'));
    const ids = rows.map((r) => r.dataset.modelId);
    const disabledOpusBtn = document.querySelector<HTMLButtonElement>(
      '[data-model-id="opendesign:claude-opus-4.8"] .otv-sc-default-btn',
    );
    const disabledImgBtn = document.querySelector<HTMLButtonElement>(
      '[data-model-id="opendesign:nano-banana-3"] .otv-sc-default-btn',
    );
    const counts = Array.from(document.querySelectorAll('.otv-sc-seg-count')).map((el) => el.textContent?.trim());
    return {
      ids,
      magiCount: ids.filter((id) => id === 'opendesign:magi-2').length,
      opusDisabled: Boolean(disabledOpusBtn?.disabled),
      imgDisabled: Boolean(disabledImgBtn?.disabled),
      counts,
    };
  });
  assert.equal(initialCheck.magiCount, 1);
  assert.equal(initialCheck.opusDisabled, true);
  assert.equal(initialCheck.imgDisabled, true);
  assert.deepEqual(initialCheck.counts, ['6', '3', '1', '1', '1']);
  await capture('01-providers-opendesign-all');

  // 2. Click "Sync models" twice and confirm Magi-2 is still not duplicated.
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
        /同步模型|Sync models/.test(b.textContent ?? ''),
      );
      btn?.click();
    });
    await new Promise((r) => setTimeout(r, 250));
  }
  const magiAfterSync = await page.$$eval('[data-model-id="opendesign:magi-2"]', (els) => els.length);
  assert.equal(magiAfterSync, 1);

  // 3. Switch to "Text" tab -> Magi-2 must NOT appear; set GLM 5.4 as default.
  await page.evaluate(() => {
    const tab = Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]')).find((el) =>
      /文本|Text/.test(el.textContent ?? ''),
    );
    tab?.click();
  });
  await page.waitForFunction(() => !document.querySelector('[data-model-id="opendesign:magi-2"]'));
  await page.click('[data-model-id="opendesign:glm-5.4"] .otv-sc-default-btn');
  await page.waitForSelector('[data-model-id="opendesign:glm-5.4"] .otv-sc-default-btn[data-default="true"]');

  // 4. Open Settings -> Default Agent & Models, check dropdown options, change default, and verify persistence after reload.
  await page.click('[data-testid="settings-nav-defaults"]');
  await page.waitForSelector('[data-testid="default-model-text"][data-value="opendesign:glm-5.4"]');
  await page.click('[data-testid="default-model-text"]');
  await page.waitForSelector('[data-testid="default-model-text-option-opendesign:deepseek-v4.1-flash"]', {
    visible: true,
  });

  const dropdownState = await page.evaluate(() => {
    const opusOpt = document.querySelector<HTMLElement>(
      '[data-testid="default-model-text-option-opendesign:claude-opus-4.8"]',
    );
    const magiOpt = document.querySelector<HTMLElement>(
      '[data-testid="default-model-text-option-opendesign:magi-2"]',
    );
    return {
      opusPresent: Boolean(opusOpt),
      opusDisabled: Boolean(opusOpt?.hasAttribute('data-disabled') || opusOpt?.getAttribute('aria-disabled') === 'true'),
      magiPresent: Boolean(magiOpt),
    };
  });
  assert.equal(dropdownState.opusPresent, true);
  assert.equal(dropdownState.opusDisabled, true);
  assert.equal(dropdownState.magiPresent, false);
  await capture('02-defaults-text-dropdown');

  // Switch default to DeepSeek V4.1 Flash and reload page to verify persistence.
  await page.click('[data-testid="default-model-text-option-opendesign:deepseek-v4.1-flash"]');
  await page.waitForSelector('[data-testid="default-model-text"][data-value="opendesign:deepseek-v4.1-flash"]');

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="default-model-text"][data-value="opendesign:deepseek-v4.1-flash"]');

  // 4b. Stale unavailable saved default shows empty value/placeholder so clicking even the first available option persists.
  await providers.updateUserSettings({
    defaultModels: { text: 'opendesign:claude-opus-4.8', image: 'opendesign:nano-banana-3' },
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="default-model-text"][data-value=""]');
  await page.click('[data-testid="default-model-text"]');
  await page.waitForSelector('[data-testid="default-model-text-option-opendesign:deepseek-v4.1-flash"]', {
    visible: true,
  });
  await page.click('[data-testid="default-model-text-option-opendesign:deepseek-v4.1-flash"]');
  await page.waitForSelector('[data-testid="default-model-text"][data-value="opendesign:deepseek-v4.1-flash"]');

  // 5. Missing runtimeKey surfaces visible warning banner in Providers view without breaking media models.
  await signIn({ withRuntimeKey: false });
  await page.click('[data-testid="settings-nav-models"]');
  await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      /同步模型|Sync models/.test(b.textContent ?? ''),
    );
    btn?.click();
  });
  await page.waitForSelector('[data-testid="provider-catalog-warning"]');
  await page.waitForSelector('[data-model-id="opendesign:magi-2"]');
  await capture('03-providers-missing-runtime-key-warning');
});
