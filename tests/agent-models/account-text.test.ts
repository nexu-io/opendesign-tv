import { OPENTV_MCP_TOOL_MAP } from '../../server/mcp/tools.ts';
import { ModelUnavailableError, NoAccountModelError } from '../../server/providers/store.ts';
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
import { createServer as createStudio } from '../../server/index.ts';
import { DEFAULT_MODEL_BY_MODALITY } from '../../shared/model-presets.ts';
import { createLink } from '../../server/agent-models/link.ts';
import { LinkError } from '../../server/providers/link.ts';
import { AgentRuntime } from '../../server/agents/runtime.ts';
import { eventBus } from '../../server/events.ts';
import { extractProjectEntities } from '../../server/projects/entities.ts';
import { TemplateStore } from '../../server/projects/templates.ts';
import { ProjectStore } from '../../server/projects/store.ts';
import { clearOpenDesignCaches, getAccountBalanceUsd } from '../../server/providers/opendesign.ts';
import { createWorkflowProviderAdapter, loadLocalEnvOnce, ProviderService } from '../../server/providers/store.ts';
import { WorkflowExecutor } from '../../server/workflows/executor.ts';
import { classifyNodeError } from '../../web/src/utils/monetization.ts';

const resetAt = '2026-12-16T10:00:00Z';
const rechargeUrl = 'https://billing.open-design.ai/plans';
const firstModel = {
  id: 'one', name: 'Model One', context_length: 64000, max_completion_tokens: 8192,
  supports_reasoning: true, architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
  default: true, enabled: true,
};

async function fixture(t: TestContext) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'opentv-account-'));
  const amr = path.join(home, '.amr');
  await mkdir(amr);
  loadLocalEnvOnce(home);
  const original = process.env;
  process.env = {
    HOME: home, USERPROFILE: home, AMR_HOME: amr, LOCALAPPDATA: home, XDG_DATA_HOME: home,
    TEMP: home, TMP: home, TMPDIR: home,
    OPENTV_VELA_BIN: process.execPath, SystemRoot: original.SystemRoot, OPENTV_TELEMETRY: '0',
    NODE_TEST_CONTEXT: original.NODE_TEST_CONTEXT, NO_PROXY: '127.0.0.1',
  };
  clearOpenDesignCaches();
  const runtimeKey = randomUUID();
  const controlKey = randomUUID();
  const atlasKey = randomUUID();
  const state = {
    status: 200, catalog: 0, chats: 0, atlas: 0, tools: false, json: 0, streamError: false,
    chatGate: undefined as Promise<void> | undefined,
    media: [{ model: 'still', kind: 'image' }],
    models: [firstModel, { id: 'two' }],
    error: { message: 'private upstream diagnostic' } as Record<string, unknown>,
  };
  const server = createServer(async (req, res) => {
    const json = (data: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    const bearer = req.headers.authorization;
    if (req.url === '/byok/models' && bearer) return json({ data: [{ id: 'custom' }, { id: 'gpt-image-1' }, { id: 'tts-1' }] });
    if (req.url === '/byok/images/generations' || req.url === '/byok/audio/speech') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const image = req.url.endsWith('generations');
      if (!bearer || JSON.parse(raw).model !== (image ? 'gpt-image-1' : 'tts-1')) return json({}, 400);
      if (image) return json({ data: [{ b64_json: 'aW1hZ2U=' }] });
      return res.end('speech');
    }
    if (req.url === '/byok/chat/completions' && bearer && bearer !== 'Bearer ' + runtimeKey) {
      return json({ choices: [{ message: { content: 'compatible' } }] });
    }
    if (req.url === '/atlas/api/v1/models') return json({ data: [] });
    if (req.url === '/api/v1/media/models?include_audio=true' && bearer === 'Bearer ' + controlKey) {
      return json({ models: state.media });
    }
    if (req.url === '/atlas/v1/chat/completions' && bearer === 'Bearer ' + atlasKey) {
      state.atlas++;
      return json({ choices: [{ message: { content: 'atlas' } }] });
    }
    if (bearer !== 'Bearer ' + runtimeKey) return json({}, 403);
    if (req.url === '/link/v1/models') {
      state.catalog++;
      return json({ data: state.models });
    }
    if (req.url !== '/link/v1/chat/completions') return json({}, 404);
    state.chats++;
    let raw = '';
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    if (!state.models.some(m => m.id === body.model)) return json({ error: { code: 'model_not_found' } }, 404);
    if (state.chatGate) await state.chatGate;
    if (state.status !== 200) return json({ error: state.error }, state.status);
    if (body.stream) {
      if (body.model !== 'one' || !body.tools?.length || body.tool_choice !== 'auto') return json({}, 400);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (delta: unknown) => res.write('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n');
      res.write(': ping\r\n\r\n');
      send({ reasoning: 'hidden reasoning' });
      if (state.streamError) {
        send({ content: 'partial' });
        const error = { code: 'tier_limit_exceeded', message: 'private upstream diagnostic' };
        return res.end('data: ' + JSON.stringify({ error, choices: [{ delta: { content: 'ignored' } }] }));
      }
      const last = body.messages.at(-1);
      if (last.role !== 'tool') {
        send({ tool_calls: [{ index: 0, id: 'call1', function: { name: 'get_', arguments: '{' } }] });
        send({ tool_calls: [{ index: 0, function: { name: 'canvas', arguments: '}' } }] });
      } else {
        state.tools = last.tool_call_id === 'call1' && Boolean(JSON.parse(last.content).revision);
        send({ content: 'Hello' });
        return res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: ' world' } }] }));
      }
      return res.end('data: [DONE]\n\n');
    }
    if (body.response_format?.type === 'json_object') state.json++;
    const content = JSON.stringify({
      entities: [{ name: 'Link character', kind: 'character' }],
      shots: [{ title: 'Opening', scene: 'Link scene', durationSec: 5 }], model: body.model,
    });
    return json({ choices: [{ message: { content } }] });
  });
  t.after(async () => {
    process.env = original;
    clearOpenDesignCaches();
    server.close();
    server.closeAllConnections();
    await rm(home, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const apiUrl = 'http://127.0.0.1:' + address.port;
  const signIn = async (withRuntime = true) => {
    const prod = { apiUrl, controlKey, runtimeKey: withRuntime ? runtimeKey : undefined, linkUrl: apiUrl + '/link/v1/' };
    await writeFile(path.join(amr, 'config.json'), JSON.stringify({ profiles: { prod } }));
    clearOpenDesignCaches();
  };
  const providers = new ProviderService(path.join(home, 'config.json'));
  const configureAtlas = (key: boolean) => providers.upsertProvider({
    id: 'atlascloud', kind: 'atlascloud', enabled: true, baseUrl: apiUrl + '/atlas', apiKey: key ? atlasKey : '',
  });
  await configureAtlas(false);
  const store = new ProjectStore(path.join(home, 'projects'));
  const { project, canvas } = await store.createProject({ name: 'Account text' });
  const runtime = new AgentRuntime({ projectStore: store, providers });
  return { home, apiUrl, state, providers, runtime, signIn, configureAtlas, project, canvas, store };
}

test('sidebar uses available cloud credits and treats unavailable billing separately from zero', async t => {
  if (process.platform === 'win32') return t.skip('Uses a POSIX test executable');
  const { home, signIn } = await fixture(t);
  const bin = path.join(home, 'vela');
  await writeFile(bin, `#!/bin/sh
[ "$*" = "billing summary --format json" ] || exit 1
[ "$AMR_HOME" = "$HOME/.amr" ] || exit 1
printf '%s' "$TEST_SUMMARY"
`, { mode: 0o700 });
  process.env.OPENTV_VELA_BIN = bin;
  process.env.TEST_SUMMARY = JSON.stringify({ totalAvailableCreditsUsd: '12.3456', totalConsumedUsd: '987' });
  assert.equal(await getAccountBalanceUsd(), null);
  await signIn();
  assert.equal(await getAccountBalanceUsd(), 12.3456);
  process.env.TEST_SUMMARY = '{"totalAvailableCreditsUsd":"0"}';
  assert.equal(await getAccountBalanceUsd(), 0);
  for (const invalid of ['{}', 'not JSON', '{"totalAvailableCreditsUsd":""}', '{"totalAvailableCreditsUsd":null}']) {
    process.env.TEST_SUMMARY = invalid;
    assert.equal(await getAccountBalanceUsd(), null);
  }
});

test('native turns stream Link text and execute fragmented tool calls after sign-in', async t => {
  const { state, runtime, providers, project, signIn } = await fixture(t);
  const session = await runtime.createSession(project.id);
  const send = () => runtime.sendMessage(project.id, session.id, { content: 'Show canvas' });
  await assert.rejects(send, /AtlasCloud API key is missing/);
  await signIn();
  const catalog = await providers.listModels({ providerId: 'opendesign-account' });
  assert.ok(catalog.some(m => m.id === 'opendesign:still' && m.modality === 'image'));
  assert.ok(catalog.some(m => m.id === 'opendesign:one' && m.displayName === 'Model One' && m.modality === 'text'));
  const deltas: unknown[] = [];
  t.after(eventBus.subscribe(e => { if (e.type === 'agent:delta') deltas.push(e.payload?.delta); }));
  const result = await send();
  assert.deepEqual(deltas, ['Hello', ' world']);
  assert.equal(result.messages.at(-1)?.content, 'Hello world');
  assert.equal(result.messages.at(-1)?.toolCalls?.[0].status, 'completed');
  assert.equal(result.modelId, 'opendesign:one');
  assert.equal(state.tools, true);
  assert.equal(state.catalog, 1);
  assert.equal(state.chats, 2);
});

test('account text prefers the marked Link default even when listed second, then falls back to the first', async t => {
  const { signIn, providers, state } = await fixture(t);
  await signIn();
  state.models.reverse();
  const options = { providerId: 'opendesign-account', modality: 'text' as const };
  const models = await providers.listModels(options);
  assert.deepEqual(models.map(m => [m.id, m.isDefault]), [['opendesign:two', undefined], ['opendesign:one', true]]);
  assert.equal((await providers.resolveModel()).model.id, 'opendesign:one');

  state.models = [{ id: 'two' }, { id: 'one' }];
  await providers.listModels({ ...options, refresh: true });
  assert.equal((await providers.resolveModel()).model.id, 'opendesign:two');
});

test('configured AtlasCloud keeps its presets and explicit account models still use Link', async t => {
  const { signIn, configureAtlas, providers, state } = await fixture(t);
  await signIn();
  await configureAtlas(true);
  const result = await providers.generateText({ messages: [], model: DEFAULT_MODEL_BY_MODALITY.text });
  assert.equal(result.content, 'atlas');
  assert.equal(state.atlas, 1);
  assert.equal(state.catalog, 0);
  assert.equal(state.chats, 0);
  const account = await providers.generateText({ messages: [], model: 'opendesign:two' });
  assert.equal(JSON.parse(account.content).model, 'two');
});

test('saved agents drop incompatible models only when falling back to Native', async t => {
  const { providers } = await fixture(t);
  for (const [agentId, expected] of [
    ['opencode', { agentId: 'opentv-native' }],
    ['builtin', { agentId: 'opentv-native', modelId: 'saved' }],
    ['deepseek-harness', { agentId: 'dsh', modelId: 'saved' }],
  ] as const) {
    await providers.updateUserSettings({ defaultAgent: { agentId, modelId: 'saved' } });
    assert.deepEqual((await providers.getUserSettings()).defaultAgent, expected);
  }
});

test('legacy canvas provider pins and extraction honor the preferred Link text model', async t => {
  const { signIn, providers, store, project, canvas, state } = await fixture(t);
  await signIn();
  const settings = await providers.updateUserSettings({
    defaultAgent: { agentId: 'builtin' }, defaultModels: { text: 'opendesign:two' },
  });
  assert.equal(settings.defaultAgent?.agentId, 'opentv-native');
  const gateway = createWorkflowProviderAdapter(providers);
  const executor = new WorkflowExecutor(store, gateway);
  for (const type of ['text', 'script', 'director'] as const) {
    const { node } = await store.addNode(project.id, canvas.id, {
      type, data: { prompt: 'Scene', providerId: 'atlascloud', model: DEFAULT_MODEL_BY_MODALITY.text },
    });
    const result = await executor.runNode(project.id, canvas.id, node.id, { autoCreateWorkflow: false });
    const take = result.node.data.takeHistory?.at(-1);
    assert.equal(take?.modelId, 'opendesign:two');
    assert.equal(take?.providerId, 'opendesign-account');
    assert.match(result.node.data.outputText ?? '', /Link scene/);
  }
  const result = await extractProjectEntities(store, gateway, project.id, { text: 'Story' });
  assert.equal(result.entities[0].name, 'Link character');
  assert.equal(state.json, 3);
  assert.equal(state.chats, 4);
});

test('missing runtime credentials never use control credentials and Link errors stay safe', async t => {
  const { signIn, providers, state } = await fixture(t);
  await signIn(false);
  const generate = () => providers.generateText({ model: 'opendesign:one', messages: [] });
  await assert.rejects(generate, /401.*重新登录/);
  await assert.rejects(providers.generateText({ messages: [] }), /401.*重新登录/);
  assert.equal(state.chats, 0);
  await signIn();
  for (const [status, pattern] of [[402, /credits.*余额/], [429, /Rate limit.*频繁/], [401, /Sign in.*登录/], [503, /Service unavailable.*暂不可用/]] as const) {
    state.status = status;
    await assert.rejects(generate, (error: Error) => {
      assert.match(error.message, pattern);
      assert.doesNotMatch(error.message, /private upstream/);
      return true;
    });
  }
});

test('catalog metadata survives validation and caller cancellation stops discovery', async t => {
  const { signIn } = await fixture(t);
  await signIn();
  const link = createLink();
  await assert.rejects(link.loadCatalog(AbortSignal.abort()), { name: 'AbortError' });
  const { data } = await link.loadCatalog();
  assert.deepEqual(data[0], firstModel);
  assert.deepEqual(data[1], { id: 'two' });
});

test('a final stream error interrupts the native turn without exposing diagnostics', async t => {
  const { signIn, runtime, project, state } = await fixture(t);
  await signIn();
  state.streamError = true;
  const events: string[] = [];
  t.after(eventBus.subscribe(event => events.push(event.type)));
  const session = await runtime.createSession(project.id, { agentId: 'builtin' });
  assert.equal(session.agentId, 'opentv-native');
  await assert.rejects(runtime.sendMessage(project.id, session.id, { agentId: 'builtin', content: 'Hello' }),
    (error: Error) => {
      assert.ok(error instanceof LinkError);
      assert.equal(error.billing?.code, 'tier_limit_exceeded');
      assert.doesNotMatch(error.message, /private upstream/);
      return true;
    });
  assert.ok(events.includes('agent:delta'));
  assert.ok(events.includes('agent:error'));
  assert.ok(!events.includes('agent:done'));
  const saved = await runtime.getSession(project.id, session.id);
  assert.doesNotMatch(JSON.stringify(saved), /private upstream|hidden reasoning/);
  assert.equal(saved?.messages.at(-1)?.streaming, false);
  assert.equal(saved?.billing?.code, 'tier_limit_exceeded');
});

test('failed Link turns publish only safe billing data and clear it on the next turn', { timeout: 10_000 }, async t => {
  const { signIn, runtime, project, state, store, providers } = await fixture(t);
  await signIn();
  const session = await runtime.createSession(project.id);
  const expected = { code: 'insufficient_balance', resetAt, rechargeUrl };
  state.status = 402;
  state.error = { code: expected.code, message: 'private diagnostic', details: { reset_at: resetAt, recharge_url: rechargeUrl } };
  const failed = Promise.withResolvers<Record<string, unknown> | undefined>();
  t.after(eventBus.subscribe(event => {
    if (event.type === 'agent:error' && event.sessionId === session.id) failed.resolve(event.payload);
  }));
  const snapshots: unknown[] = [];
  const reads: Promise<unknown>[] = [];
  t.after(runtime.subscribeSession(session.id, current => {
    snapshots.push(current.billing);
    if (current.state === 'running') reads.push(runtime.getSession(project.id, session.id));
  }));
  const started = await runtime.startTurn(project.id, session.id, { content: 'Hello' });
  assert.equal(started.session.state, 'running');
  const error = await failed.promise;
  await Promise.all(reads);
  assert.deepEqual(snapshots.at(-1), expected);
  assert.deepEqual(error?.billing, expected);
  const restored = new AgentRuntime({ projectStore: store, providers });
  const [saved] = await restored.listSessions(project.id);
  assert.deepEqual(saved.billing, expected);
  assert.doesNotMatch(JSON.stringify([saved, error]), /private diagnostic/);
  assert.equal(state.chats, 1);

  saved.billing.rechargeUrl = 'javascript:alert(1)';
  await restored.saveSession(saved);
  assert.equal((await restored.getSession(project.id, session.id))?.billing?.rechargeUrl, 'https://go.open-design.ai/');
  assert.equal(state.chats, 1);
  state.status = 200;
  const result = await restored.sendMessage(project.id, session.id, { content: 'Continue' });
  assert.equal(result.state, 'idle');
  assert.equal(result.billing, undefined);
});

test('edits during a turn and a late stop preserve the terminal billing error', { timeout: 10_000 }, async t => {
  const { signIn, runtime, project, providers } = await fixture(t);
  await signIn();
  const session = await runtime.createSession(project.id);
  const release = Promise.withResolvers<void>();
  let sessionStarted = false;
  t.mock.method(providers, 'listModels', async () => {
    if (sessionStarted) await release.promise;
    return [];
  });
  const generate = t.mock.method(providers, 'generateText', async () => { throw new LinkError(402); });
  const failed = Promise.withResolvers<void>();
  t.after(runtime.subscribeSession(session.id, current => {
    if (current.state === 'running') sessionStarted = true;
    if (current.state === 'failed') failed.resolve();
  }));
  await runtime.startTurn(project.id, session.id, { content: 'Hello' });
  await runtime.updateSession(project.id, session.id, { title: 'Renamed', agentId: 'next-agent', modelId: 'next-model' });
  release.resolve();
  await failed.promise;
  const saved = await runtime.stopSession(project.id, session.id);
  assert.equal(generate.mock.callCount(), 1);
  assert.equal(saved?.state, 'failed');
  assert.equal(saved.title, 'Renamed');
  assert.equal(saved.agentId, 'next-agent');
  assert.equal(saved.modelId, 'next-model');
  assert.equal(saved.billing?.code, 'insufficient_balance');
});

test('blocking agent messages preserve Link error classification and billing on reconnect', async t => {
  const { signIn, runtime, project, state, home, store, providers } = await fixture(t);
  await signIn();
  const session = await runtime.createSession(project.id);
  const studio = await createStudio({
    projectsDir: store.projectsRoot, configPath: providers.configPath,
    templatesPath: path.join(home, 'templates.json'), enableWatcher: false,
  });
  t.after(async () => { await studio.close(); });
  const { url } = await studio.listen(0, '127.0.0.1');
  const endpoint = `${url}/api/projects/${project.id}/agent/sessions/${session.id}`;
  const send = () => fetch(`${endpoint}/messages`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: 'Hello' }),
  });
  for (const [upstream, classification] of [
    [400, undefined], [401, 'auth_expired'], [429, 'rate_limited'], [503, undefined], [403, undefined],
  ] as const) {
    state.status = upstream;
    const response = await send();
    assert.equal(response.status, upstream === 403 ? 403 : 400);
    const body = await response.json();
    assert.equal(body.billing, undefined);
    assert.doesNotMatch(body.error, /private upstream/);
    assert.equal(classifyNodeError(Object.assign(new Error(body.error), { body, status: response.status })), classification);
  }
  for (const [status, code] of [[402, 'insufficient_balance'], [403, 'tier_limit_exceeded'], [400, 'tier_limit_exceeded']] as const) {
    state.status = status;
    state.error = { code, details: { reset_at: resetAt, recharge_url: rechargeUrl } };
    const response = await send();
    assert.equal(response.status, status);
    const { billing } = await response.json();
    assert.deepEqual(billing, { code, resetAt, rechargeUrl });
    const events = await fetch(`${endpoint}/events`, { signal: AbortSignal.timeout(5000) });
    let frame = '';
    for await (const chunk of events.body!.pipeThrough(new TextDecoderStream())) {
      frame += chunk;
      if (frame.includes('\n\n')) break;
    }
    assert.match(frame, /^event: snapshot/);
    assert.deepEqual(JSON.parse(frame.split('\n')[1].slice(6)).session.billing, billing);
    t.diagnostic(`POST /messages ${status} and GET /events snapshot ${JSON.stringify(billing)}`);
  }
  assert.equal(state.chats, 8);
});

test('account pins reject unprefixed IDs and a configured compatible provider stays on BYOK', async t => {
  const { providers, state, signIn, apiUrl } = await fixture(t);
  await signIn();
  await assert.rejects(providers.generateText({
    providerId: 'opendesign-account', model: 'one', messages: [],
  }), /opendesign:/);
  await providers.upsertProvider({
    id: 'byok', kind: 'openai-compatible', enabled: true, apiKey: randomUUID(), baseUrl: apiUrl + '/byok',
  });
  const result = await providers.generateText({ model: 'custom', messages: [] });
  assert.equal(result.providerId, 'byok');
  assert.equal(result.content, 'compatible');
  assert.equal(state.catalog, 0);
  assert.equal(state.chats, 0);
});

test('Link billing details survive extraction while invalid fields and oversized errors stay private', async t => {
  const { providers, store, signIn, project, state } = await fixture(t);
  await signIn();
  state.status = 402;
  state.error = { code: 'insufficient_balance', details: { reset_at: resetAt, recharge_url: rechargeUrl } };
  await assert.rejects(extractProjectEntities(store, createWorkflowProviderAdapter(providers), project.id, { text: 'Hello' }),
    (error: Error) => {
      assert.ok(error instanceof LinkError);
      assert.deepEqual(error.billing, { code: 'insufficient_balance', resetAt, rechargeUrl });
      return true;
    });
  state.status = 400;
  state.error = { code: 'tier_limit_exceeded', details: { reset_at: resetAt, recharge_url: 'https://open-design.ai/plans' } };
  const generate = () => providers.generateText({ model: 'opendesign:one', messages: [] });
  await assert.rejects(generate(), (error: LinkError) => {
    assert.match(error.message, /Plan limit.*套餐限额/);
    assert.equal(error.billing?.resetAt, resetAt);
    assert.equal(error.billing?.rechargeUrl, 'https://open-design.ai/plans');
    return true;
  });
  for (const url of ['http://open-design.ai', 'https://open-design.ai.evil.test/', 'https://evilopen-design.ai',
    'https://open-design.ai@evil.test', 'https://user@go.open-design.ai', 'javascript:alert(1)', 123]) {
    const error = new LinkError(402, { error: { details: { recharge_url: url, reset_at: '2026-02-31T00:00:00Z' } } });
    assert.equal(error.billing?.rechargeUrl, 'https://go.open-design.ai/');
    assert.equal(error.billing?.resetAt, undefined);
  }
  state.error = { message: 'x'.repeat(4096), code: 'tier_limit_exceeded' };
  await assert.rejects(generate(), (error: LinkError) => {
    assert.equal(error.billing, undefined);
    assert.doesNotMatch(error.message, /xxx/);
    return true;
  });
});

test('browser login selects Link for the agent and canvas and both billing errors offer plans', async t => {
  const executablePath = process.env.CHROME_PATH;
  const screenshots = process.env.OPENTV_SCREENSHOTS;
  if (!executablePath || !existsSync(executablePath) || !existsSync('web/dist/index.html')) {
    return t.skip('Requires npm run build and CHROME_PATH');
  }
  const browser = await puppeteer.launch({ executablePath, args: ['--no-sandbox', '--accept-lang=zh-CN,zh', '--disable-gpu'] });
  const { home, providers, store, signIn, state } = await fixture(t);
  state.models.reverse(); // Exercise the shared Home, agent and canvas picker with the default listed second.
  const releaseChat = Promise.withResolvers<void>();
  const studio = await createStudio({
    projectsDir: store.projectsRoot, configPath: providers.configPath,
    templatesPath: path.join(home, 'templates.json'), enableWatcher: false,
  });
  t.after(async () => {
    releaseChat.resolve();
    await browser.close();
    await studio.close();
  });
  const { url } = await studio.listen(0, '127.0.0.1');
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  const capture = async (name: string) => {
    if (!screenshots) return;
    const link = await page.$eval('.otv-recovery-card a', anchor => anchor.getAttribute('href'));
    t.diagnostic(`${name} Link requests=${state.chats} card href=${link}`);
    await mkdir(screenshots, { recursive: true });
    await page.waitForSelector('.react-flow__pane');
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.screenshot({ path: path.join(screenshots, `7167-${name}.png`) as `${string}.png` });
  };
  let offlineEvents = false;
  const releaseTurn = Promise.withResolvers<void>();
  let holdTasks = false;
  await page.setRequestInterception(true);
  page.on('request', async request => {
    const target = new URL(request.url());
    if (target.origin !== new URL(url).origin) return request.abort();
    if (request.method() === 'DELETE' && target.pathname.includes('/queue/')) return;
    if (holdTasks && target.pathname === '/api/agent/tasks') return;
    if (offlineEvents && target.pathname === '/api/events') return request.abort();
    if (offlineEvents && target.pathname.endsWith('/turn')) {
      const response = await fetch(target, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: request.postData(),
      });
      const body = await response.text();
      await releaseTurn.promise;
      return request.respond({ status: response.status, contentType: 'application/json', body });
    }
    if (target.pathname === '/api/agents') {
      const agents = ['codex', 'claude', 'hermes', 'opencode'].map(id => ({
        id, label: id, installed: true, models: id === 'hermes' ? [] : [id, id + '/second'],
      }));
      return request.respond({ contentType: 'application/json', body: JSON.stringify({ agents }) });
    }
    if (target.pathname === '/api/account/login') {
      await signIn();
      return request.respond({ contentType: 'application/json', body: JSON.stringify({
        account: { signedIn: false, connectorInstalled: true },
      }) });
    }
    return request.continue();
  });
  const connected = page.waitForResponse(response => response.url().endsWith('/api/events'));
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await connected;
  await page.waitForSelector('[data-testid="sidebar-user-btn"]');
  const homeTasks = page.waitForRequest(request => request.url().endsWith('/api/agent/tasks'));
  eventBus.emit({ type: 'connected' });
  await homeTasks;
  await page.click('[data-testid="sidebar-user-btn"]');
  await page.waitForFunction(() => {
    const login = [...document.querySelectorAll<HTMLButtonElement>('button.otv-nav-item')]
      .find(button => /登录 OpenDesign|Sign in with OpenDesign/.test(button.innerText));
    login?.click();
    return !!login;
  });
  await page.waitForFunction(() => document.querySelector('[data-testid="home-model"]')?.textContent?.includes('Model One'));
  const choose = async (field: string, id: string) => {
    await page.click(`[data-testid="home-${field}"]`);
    const option = `[data-testid="home-${field}-option-${id}"]`;
    await page.waitForSelector(option, { visible: true });
    assert.equal(await page.$('[data-testid="home-agent-option-opencode"]'), null);
    await page.click(option);
    await page.waitForSelector(`[data-testid="home-${field}"][data-value="${id}"]`);
  };
  await choose('agent', 'codex');
  await choose('model', 'codex/second');
  await choose('agent', 'claude');
  await page.waitForSelector('[data-testid="home-model"][data-value="claude"]');
  await choose('agent', 'hermes');
  await page.waitForSelector('[data-testid="home-model"]:disabled[data-value=""]');
  await choose('agent', 'codex');
  await page.waitForSelector('[data-testid="home-model"][data-value="codex/second"]');
  await choose('agent', 'opentv-native');
  await choose('model', 'opendesign:two');
  state.status = 402;
  state.chatGate = releaseChat.promise;
  state.error = { code: 'insufficient_balance', details: { reset_at: resetAt, recharge_url: rechargeUrl } };
  await page.type('[data-testid="home-composer-input"]', 'Hello');
  const submitted = page.waitForRequest(req => req.url().endsWith('/turn') && req.method() === 'POST');
  await page.keyboard.press('Enter');
  assert.equal(JSON.parse((await submitted).postData()!).modelId, 'opendesign:two');
  await page.waitForSelector('.otv-queue-tray');
  const [running] = await studio.agentRuntime.listAllTaskSummaries();
  await studio.agentRuntime.enqueueMessage(running.projectId, running.id, { content: 'Follow up' });
  const remove = await page.waitForSelector('.otv-queue-actions .is-danger');
  const deleting = page.waitForRequest(request => request.method() === 'DELETE' && request.url().includes('/queue/'));
  await remove!.click();
  const heldDelete = await deleting;
  const deleted = await (await fetch(heldDelete.url(), { method: 'DELETE' })).json();
  assert.equal(deleted.session.state, 'running');
  releaseChat.resolve();
  const card = '.otv-recovery-card.is-failed';
  const verifyBalance = async () => {
    const link = `${card} a[href="${rechargeUrl}"]`;
    await page.waitForSelector(link, { visible: true });
    const reset = await page.$eval(link, (anchor, date) => {
      const text = anchor.parentElement?.textContent ?? '';
      return ['zh-CN', 'en-US'].some(locale => text.includes(new Date(date).toLocaleString(locale)));
    }, resetAt);
    assert.ok(reset);
    assert.equal(await page.$(`.otv-toast-stack a[href="${rechargeUrl}"]`), null);
    assert.equal(state.chats, 1);
  };
  await verifyBalance();
  const delivered = page.waitForResponse(response => response.url() === heldDelete.url());
  await heldDelete.respond({ contentType: 'application/json', body: JSON.stringify(deleted) });
  await (await delivered).json();
  await verifyBalance();
  await capture('402');
  offlineEvents = true;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await verifyBalance();
  await capture('402-restored');
  state.status = 403;
  state.error = { code: 'tier_limit_exceeded', details: { recharge_url: 'https://not-open-design.ai/' } };
  t.after(eventBus.subscribe(event => {
    if (event.type === 'agent:error') offlineEvents = false;
  }));
  await page.waitForSelector('.otv-agent-composer textarea');
  await page.type('.otv-agent-composer textarea', 'Again');
  await page.keyboard.press('Enter');
  await page.waitForSelector(`${card} a[href="https://go.open-design.ai/"]`, { visible: true });
  const delayed = page.waitForResponse(response => response.url().endsWith('/turn'));
  releaseTurn.resolve();
  assert.equal((await (await delayed).json()).session.state, 'running');
  assert.match(await page.$eval(card, el => el.textContent ?? ''), /套餐限额|plan limit/i);
  assert.doesNotMatch(await page.$eval(card, el => el.innerHTML), /not-open-design|2026/);
  assert.equal(state.chats, 2);
  await capture('403-reconnected');

  await page.waitForSelector('.react-flow__pane');
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('opentv:add-node-center', { detail: { nodeType: 'text' } }));
  });
  const picker = await page.waitForSelector('.otv-param-dock .otv-dock-footer-controls .otv-dock-inline-btn');
  await picker!.evaluate(button => (button as HTMLButtonElement).click());
  await page.waitForSelector('.otv-dock-popover .otv-mention-item');
  const labels = await page.$$eval('.otv-dock-popover .otv-mention-item', rows => rows.map(row => row.textContent));
  assert.equal(labels.length, 2);
  assert.ok(labels.every(label => label?.includes('opendesign:')));
  assert.equal(state.chats, 2);
  assert.ok(await page.$(`${card} a[href="https://go.open-design.ai/"]`));
  await page.click('.otv-session-trigger-btn');
  await page.click('.otv-session-drawer .otv-scope-tab:nth-child(2)');
  holdTasks = true;
  const pendingTasks = page.waitForRequest(request => request.url().endsWith('/api/agent/tasks'));
  eventBus.emit({ type: 'connected' });
  const held = await pendingTasks;
  holdTasks = false;
  const { tasks } = await (await fetch(held.url())).json();
  const [task] = tasks;
  await studio.agentRuntime.updateSession(task.projectId, task.id, { title: 'Fresh task' });
  await page.waitForFunction(() => document.querySelector('.otv-session-drawer')?.textContent?.includes('Fresh task'));
  const background = { ...task, projectId: 'other', id: 'background', title: 'Background task' };
  tasks.push(background);
  await held.respond({ contentType: 'application/json', body: JSON.stringify({ tasks }) });
  await page.waitForFunction(() => document.querySelector('.otv-session-drawer')?.textContent?.includes('Background task'));
  assert.match(await page.$eval('.otv-session-drawer', drawer => drawer.textContent ?? ''), /Fresh task/);
  const toast = '.otv-toast-stack a[href="https://go.open-design.ai/"]';
  assert.equal(await page.$(toast), null);
  const billing = { code: 'insufficient_balance', rechargeUrl: 'https://not-open-design.ai/' };
  const failed = {
    ...background, state: 'failed', messages: [{ role: 'user', content: 'Hello' }],
    error: 'Insufficient credits', billing,
  };
  eventBus.emit({ type: 'agent:session', projectId: 'other', payload: { session: failed } });
  eventBus.emit({
    type: 'agent:error', projectId: 'other', sessionId: 'background', payload: { error: failed.error, billing },
  });
  await page.waitForSelector(toast, { visible: true });
  if (screenshots) await page.screenshot({ path: path.join(screenshots, '7167-background.png') as `${string}.png` });
  assert.equal(state.chats, 2);
});

test('keyless signed-out pickers retain native text models and recover from a stale CLI catalog', async t => {
  const executablePath = process.env.CHROME_PATH;
  if (!executablePath || !existsSync(executablePath) || !existsSync('web/dist/index.html')) {
    return t.skip('Requires npm run build and CHROME_PATH');
  }
  const browser = await puppeteer.launch({ executablePath, args: ['--no-sandbox', '--accept-lang=zh-CN,zh', '--disable-gpu'] });
  const { home, providers, store } = await fixture(t);
  const studio = await createStudio({
    projectsDir: store.projectsRoot, configPath: providers.configPath,
    templatesPath: path.join(home, 'templates.json'), enableWatcher: false,
  });
  t.after(async () => {
    await browser.close();
    await studio.close();
  });
  const { url } = await studio.listen(0, '127.0.0.1');
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  await page.evaluateOnNewDocument(() => localStorage.setItem('opentv.agent.favorites.v1',
    JSON.stringify([{ agentId: 'codex', modelId: 'obsolete' }])));
  let catalog = 'startup';
  const catalogRequests: string[] = [];
  const sent: string[] = [];
  await page.setRequestInterception(true);
  page.on('request', request => {
    const target = new URL(request.url());
    if (target.origin !== new URL(url).origin) return request.abort();
    if (target.pathname === '/api/agents') {
      catalogRequests.push(target.search);
      const agents = [{ id: 'codex', label: 'Codex', installed: true, models: catalog ? [catalog] : [] }];
      return request.respond({ contentType: 'application/json', body: JSON.stringify({ agents }) });
    }
    if (target.pathname.endsWith('/turn') && request.method() === 'POST') {
      sent.push(JSON.parse(request.postData()!).modelId);
      catalog = 'enriched';
      return request.respond({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Catalog changed' }) });
    }
    return request.continue();
  });

  const initial = page.waitForResponse(res => res.url().endsWith('/api/agents'));
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await initial;
  await page.waitForSelector('[data-testid="home-agent"]');
  catalog = 'quick';
  const native = DEFAULT_MODEL_BY_MODALITY.text;
  await page.waitForSelector(`[data-testid="home-model"]:enabled[data-value="${native}"]`);
  await page.click('[data-testid="home-agent"]');
  await page.waitForSelector('[data-testid="home-agent-option-codex"]', { visible: true });
  await page.click('[data-testid="home-agent-option-codex"]');
  await page.waitForSelector('[data-testid="home-model"][data-value="quick"]');
  await page.keyboard.press('Escape');
  await page.type('[data-testid="home-composer-input"]', 'Test');
  await page.keyboard.press('Enter');
  const updated = '.otv-agent-composer button[title="Codex · enriched"]';
  await page.waitForSelector(updated);
  assert.deepEqual(sent, ['quick']);

  assert.equal(catalogRequests.at(-1), '');
  const [project] = await store.listProjects();
  const [session] = await studio.agentRuntime.listSessions(project.id);
  const snapshot = (state: 'running' | 'failed') => eventBus.emit({
    type: 'agent:session', projectId: project.id, payload: { session: { ...session, agentId: 'codex', state } },
  });
  const before = catalogRequests.length;
  catalog = 'recovered';
  snapshot('running');
  snapshot('failed');
  snapshot('failed');
  await page.waitForSelector('.otv-picker-trigger[title="Codex · recovered"]');

  catalog = '';
  snapshot('running');
  snapshot('failed');
  const empty = '.otv-picker-trigger[data-value=""]';
  await page.waitForSelector(empty);
  assert.deepEqual(catalogRequests.slice(before), ['', '']);
  assert.match(await page.$eval(empty, el => el.textContent!), /暂无可用模型|No models available/);
  const input = '.otv-agent-composer textarea';
  await page.type(input, 'draft');
  await page.keyboard.press('Enter');
  assert.ok(await page.$('.otv-turn-action:disabled'));
  assert.equal(await page.$eval(input, el => (el as HTMLTextAreaElement).value), 'draft');

  catalog = 'newer';
  await page.click(empty);
  await page.waitForSelector('.otv-picker-trigger[title="Codex · newer"]');
  await page.waitForSelector('[data-model="newer"]', { visible: true });
  assert.deepEqual(sent, ['quick']);
  assert.doesNotMatch(await page.$eval('.otv-picker-col-agents', el => el.textContent!), /收藏常用|Favorites/);
  await page.click('[data-agent="opentv-native"]');
  await page.click(`[data-model="${native}"]`);
  await page.waitForSelector(`.otv-picker-trigger[data-value="${native}"]:enabled`);

  await page.waitForSelector('.react-flow__pane');
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('opentv:add-node-center', { detail: { nodeType: 'text' } }));
  });
  const picker = await page.waitForSelector('.otv-param-dock .otv-dock-footer-controls .otv-dock-inline-btn');
  await picker!.evaluate(button => (button as HTMLButtonElement).click());
  await page.waitForFunction(id =>
    Array.from(document.querySelectorAll('.otv-dock-popover .otv-mention-item')).some(row => row.textContent?.includes(id)),
  {}, native);
});

test('model picker keeps search visible and restores the selected model in a long list', async t => {
  const executablePath = process.env.CHROME_PATH;
  if (!executablePath || !existsSync(executablePath) || !existsSync('web/dist/index.html')) {
    return t.skip('Requires npm run build and CHROME_PATH');
  }
  const browser = await puppeteer.launch({ executablePath, args: ['--no-sandbox', '--accept-lang=zh-CN,zh', '--disable-gpu'] });
  const { home, providers, store, signIn, state } = await fixture(t);
  state.models.unshift(...Array.from({ length: 59 }, (_, i) => ({ id: 'before-' + i })));
  state.models.push({ ...firstModel, id: 'restricted', name: 'Restricted', default: false, enabled: false });
  state.models.push(...Array.from({ length: 60 }, (_, i) => ({ id: 'example-' + i })));
  await signIn();
  const studio = await createStudio({
    projectsDir: store.projectsRoot, configPath: providers.configPath,
    templatesPath: path.join(home, 'templates.json'), enableWatcher: false,
  });
  t.after(async () => {
    await browser.close();
    await studio.close();
  });
  const { url } = await studio.listen(0, '127.0.0.1');
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.setViewport({ width: 1440, height: 900 });
  await page.setRequestInterception(true);
  page.on('request', request => new URL(request.url()).origin === new URL(url).origin
    ? request.continue() : request.abort());
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="home-composer-input"]');
  assert.equal(await page.$('.otv-row1-start button'), null);
  await page.hover('[data-testid="home-composer-launch"]:disabled');
  await page.waitForSelector('[role="tooltip"]:popover-open');
  assert.match(await page.$eval('[role="tooltip"]', el => el.textContent!), /立即创作|Start Creating/);
  await page.focus('[data-testid="home-composer-input"]');
  await page.keyboard.press('Tab');
  await page.waitForFunction(() => /导入本地文件|Import local files/.test(
    document.querySelector('[role="tooltip"]:popover-open')?.textContent ?? '',
  ));

  const popup = '.otv-model-picker';
  const search = popup + ' input';
  const option = '.otv-model-option';
  const open = async (id: string) => {
    await page.click('[data-testid="' + id + '"]');
    await page.waitForSelector(search + ':focus');
    await page.waitForSelector('.otv-model-scroll .otv-model-provider');
  };
  await page.waitForSelector('[data-testid="home-model"][data-value="opendesign:one"]');
  const checkSelected = () => page.waitForFunction(() => {
    const list = document.querySelector('.otv-model-scroll')!.getBoundingClientRect();
    const row = document.querySelector('.otv-model-option[data-selected]')?.getBoundingClientRect();
    return row && row.top >= list.top && row.bottom <= list.bottom + 1;
  });
  const checkUnavailable = async (id: string) => {
    const disabled = '[data-testid="' + id + '-option-opendesign:restricted"]';
    await page.keyboard.type('restricted');
    await page.waitForSelector(disabled + '[data-disabled]');
    assert.match(await page.$eval(disabled, el => el.textContent!), /不可用|Unavailable/);
    await page.click(disabled);
    assert.ok(await page.$(popup));
    assert.ok(await page.$('[data-testid="' + id + '"][data-value="opendesign:one"]'));
    await page.click(popup + ' button');
    await page.waitForSelector(search + ':focus');
  };
  await open('home-model');
  await checkSelected();
  assert.equal(await page.$$eval(option, els => els.length), 1);
  const defaultLabel = '[data-testid="home-model-option-opendesign:one"] .otv-model-default';
  assert.match(await page.$eval(defaultLabel, el => el.textContent!), /^(Default|默认)$/);
  assert.equal(await page.$('.otv-model-results .otv-model-heading'), null);
  assert.equal(await page.$eval('.otv-model-count', el => el.textContent), '122');
  await page.click('.otv-model-provider');
  await page.waitForFunction(() => document.querySelectorAll('.otv-model-option').length === 122);
  await page.$eval('.otv-model-scroll', el => { el.scrollTop = el.scrollHeight; });
  assert.ok(await page.$eval(search, el => el.getBoundingClientRect().top > 0));
  await page.click('.otv-model-picker > .otv-model-provider');
  await page.waitForSelector(search + ':focus');
  await checkUnavailable('home-model');
  await page.keyboard.type('mOdEL oNE');
  assert.equal(await page.$$eval(option, els => els.length), 1);
  await page.keyboard.type('xyz');
  await page.waitForSelector('.otv-model-empty:not(:empty)');
  await page.click(popup + ' button');
  await page.waitForSelector('.otv-model-count');
  await page.keyboard.type('OPENDESIGN:example-59');
  await page.click('[data-testid="home-model-option-opendesign:example-59"]');
  await page.waitForSelector(popup, { hidden: true });
  await open('home-model');
  await checkSelected();
  assert.ok(await page.$(defaultLabel));
  assert.equal(await page.$('.otv-model-option[data-selected] .otv-model-default'), null);
  await page.keyboard.type('two');
  await page.keyboard.press('Escape');
  await page.waitForSelector(popup, { hidden: true });
  assert.ok(await page.$('[data-testid="home-model"][data-value="opendesign:example-59"]'));
  await open('home-model');
  await page.click('h1');
  await page.waitForSelector(popup, { hidden: true });
  assert.ok(await page.$('[data-testid="home-model"][data-value="opendesign:example-59"]'));

  for (const id of ['example-19', 'example-29', 'example-39', 'example-19']) {
    await open('home-model');
    await page.keyboard.type(id);
    await page.click(`[data-testid="home-model-option-opendesign:${id}"]`);
    await page.waitForSelector(popup, { hidden: true });
  }
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="home-model"][data-value="opendesign:one"]');
  await open('home-model');
  assert.deepEqual(await page.$$eval(option, els => els.map(el => el.getAttribute('data-testid'))),
    ['one', 'example-19', 'example-39', 'example-29'].map(id => 'home-model-option-opendesign:' + id));
  await page.keyboard.press('Escape');
  await page.waitForSelector(popup, { hidden: true });

  await page.click('[data-testid="nav-projects"]');
  await page.waitForSelector('[data-testid="projects-new-btn"]:enabled');
  await page.click('[data-testid="projects-new-btn"]');
  await page.waitForSelector('.react-flow__viewport');
  await page.setViewport({ width: 1080, height: 480 });
  const trigger = '.otv-picker-trigger';
  const panel = '.otv-picker-popover';
  const filter = panel + ' input';
  const results = panel + ' .otv-picker-models-list';
  await page.waitForSelector(trigger + '[data-value="opendesign:one"]');
  await page.click(trigger);
  await page.waitForSelector(filter + ':focus');
  assert.equal(await page.$$eval(panel + ' [data-model]', rows => rows.length), 122);
  await page.keyboard.type('restricted');
  const disabled = '[data-model="opendesign:restricted"]:disabled';
  await page.waitForSelector(disabled);
  assert.ok(await page.$(disabled + ' + .otv-picker-star-btn:disabled'));
  assert.match(await page.$eval(disabled, el => el.textContent!), /不可用|Unavailable/);
  await page.click(disabled);
  assert.ok(await page.$(panel));
  assert.ok(await page.$(trigger + '[data-value="opendesign:one"]'));
  await page.focus(filter);
  await page.keyboard.press('Home');
  await page.keyboard.down('Shift');
  await page.keyboard.press('End');
  await page.keyboard.up('Shift');
  await page.keyboard.press('Backspace');
  await page.waitForSelector('[data-model="opendesign:example-59"]');
  assert.ok(await page.$eval(panel, el => {
    const rect = el.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= innerHeight && rect.height <= 360 && rect.right <= innerWidth;
  }));
  const canvasTransform = () => page.$eval('.react-flow__viewport', el => getComputedStyle(el).transform);
  const zoom = await canvasTransform();
  const searchTop = () => page.$eval(filter, el => el.getBoundingClientRect().top);
  const top = await searchTop();
  await page.hover(results);
  await page.mouse.wheel({ deltaY: 6000 });
  await page.waitForFunction(sel => document.querySelector(sel)!.scrollTop > 0, {}, results);
  assert.equal(await canvasTransform(), zoom);
  assert.equal(await searchTop(), top);
  await page.click('[data-model="opendesign:example-59"]');
  await page.waitForSelector(trigger + '[data-value="opendesign:example-59"]');
  await page.click(trigger);
  await page.waitForFunction(sel => {
    const list = document.querySelector(sel)?.getBoundingClientRect();
    const row = document.querySelector(sel + ' .is-active')?.getBoundingClientRect();
    return list && row && row.top >= list.top && row.bottom <= list.bottom + 1;
  }, {}, results);
  await page.click('[data-model="opendesign:before-0"]');
  await page.waitForSelector(trigger + '[data-value="opendesign:before-0"]');
});

const magi = { model: 'magi-2', kind: 'video' };
const banana = { model: 'nano-banana-3', kind: 'image' };
const presets = {
  text: DEFAULT_MODEL_BY_MODALITY.text,
  image: 'google/nano-banana-3/text-to-image',
  video: 'sand-ai/magi-2/image-to-video',
};

for (const catalog of ['text', 'text+video', 'empty', 'full']) {
  test(`account routing matrix: ${catalog}`, async t => {
    const { providers, signIn, state, configureAtlas } = await fixture(t);
    state.media = catalog === 'full' ? [banana, magi] : catalog === 'text+video' ? [magi] : [];
    state.models = catalog === 'empty' ? [] : [firstModel];
    await signIn();
    for (const atlas of ['configured', 'keyless', 'disabled']) {
      if (atlas === 'disabled') {
        await providers.upsertProvider({ id: 'atlascloud', kind: 'atlascloud', enabled: false });
      } else {
        await configureAtlas(atlas === 'configured');
      }
      for (const modality of ['text', 'image', 'video'] as const) {
        const resolve = () => providers.resolveModel(presets[modality], modality, 'atlascloud');
        const available = modality === 'text' ? state.models.length : state.media.some(m => m.kind === modality);
        if (atlas === 'configured') {
          const { provider, model } = await resolve();
          assert.equal(provider.kind, 'atlascloud');
          assert.equal(model.id, presets[modality]);
        } else if (available) {
          const { provider, model } = await resolve();
          assert.equal(provider.kind, 'opendesign-account');
          assert.equal(model.modality, modality);
        } else {
          for (const check of [resolve, () => providers.resolveModel('opendesign:stale', modality)]) {
            await assert.rejects(check, (error: Error) => {
              assert.ok(error instanceof NoAccountModelError);
              assert.equal(error.modality, modality);
              assert.match(error.message, /当前 OpenDesign 账号没有可用的/);
              assert.match(error.message, new RegExp('no available ' + modality));
              return true;
            });
          }
        }
      }
    }
    assert.equal(state.chats + state.atlas, 0);
  });
}

test('empty account media catalogs preserve configured compatible image and speech defaults', async t => {
  const { providers, apiUrl, signIn, state, project, store } = await fixture(t);
  state.media = [];
  await signIn();
  await providers.upsertProvider({
    id: 'openai', enabled: true, baseUrl: apiUrl + '/byok', apiKey: '', defaultImageModel: 'gpt-image-1',
  });
  await assert.rejects(providers.resolveModel(undefined, 'image'), NoAccountModelError);
  await providers.upsertProvider({
    id: 'byok', enabled: true, baseUrl: apiUrl + '/byok', apiKey: randomUUID(),
    defaultImageModel: 'gpt-image-1', defaultAudioModel: 'tts-1',
  });
  const image = await providers.generateImage({ prompt: 'Scene' });
  assert.equal(image.providerId, 'byok');
  assert.equal(image.outputs[0].buffer.toString(), 'image');
  const speech = await providers.generateAudio({ prompt: 'Line', providerId: 'atlascloud' });
  assert.equal(speech.providerId, 'byok');
  assert.equal(speech.outputs[0].buffer.toString(), 'speech');
  await assert.rejects(providers.resolveModel(undefined, 'video'), NoAccountModelError);
  await assert.rejects(providers.resolveModel('opendesign:stale', 'image'), NoAccountModelError);
  const result = await OPENTV_MCP_TOOL_MAP.get('opentv_batch_build_workflow')!.handler({
    projectId: project.id,
    nodes: [{ type: 'image', model: presets.image }, { type: 'audio' }, { type: 'video' }],
  }, { projectStore: store, providers, executor: new WorkflowExecutor(store, createWorkflowProviderAdapter(providers)) });
  assert.ok(Array.isArray(result.blockedNodes));
  assert.deepEqual(result.blockedNodes.map(n => n.modality), ['video']);
  await providers.upsertProvider({ id: 'byok', enabled: false });
  await assert.rejects(providers.resolveModel(undefined, 'image'), NoAccountModelError);
});

test('stale account text IDs cannot reach Link, defaults recover before submission', async t => {
  const { providers, signIn, state } = await fixture(t);
  await signIn();
  await assert.rejects(providers.generateText({ model: 'opendesign:stale', messages: [] }), ModelUnavailableError);
  assert.equal(state.chats, 0);
  await providers.updateUserSettings({ defaultModels: { text: 'opendesign:stale' } });
  assert.equal((await providers.generateText({ messages: [] })).modelId, 'opendesign:one');
  assert.equal(state.chats, 1);
});

test('the lip-sync template preserves and reports its specialized preset with only Magi-2', async t => {
  const { providers, store, state, signIn, home } = await fixture(t);
  state.media = [magi];
  state.models = [];
  await signIn();
  const templates = new TemplateStore(path.join(home, 'templates.json'));
  const { project, canvas, blockedNodes } = await templates.instantiateProject(store, 'tpl-digital-human-lipsync', { providers });
  assert.equal(project.sourceTemplateId, 'tpl-digital-human-lipsync');
  assert.equal((await store.getProject(project.id)).sourceTemplateId, project.sourceTemplateId);
  const lip = canvas.nodes.find(n => n.data.mode === 'lipsync');
  assert.ok(lip);
  assert.equal(lip.data.model, 'veed/lipsync');
  assert.equal(lip.data.status, 'idle');
  assert.ok(blockedNodes?.some(n => n.nodeId === lip.id && n.modality === 'video'));
  assert.equal(canvas.edges.filter(e => e.target === lip.id).length, 2);
  await assert.rejects(providers.resolveModel(lip.data.model, 'video'), /veed\/lipsync/);
  assert.equal(state.chats + state.atlas, 0);
});

for (const model of ['veed/lipsync', 'atlascloud/video-upscaler']) {
  test(`MCP preserves and reports an unmatched specialized preset without a mode: ${model}`, async t => {
    const { providers, project, store, state, signIn } = await fixture(t);
    state.media = [magi];
    await signIn();
    const deps = { projectStore: store, providers, executor: new WorkflowExecutor(store, createWorkflowProviderAdapter(providers)) };
    const result = await OPENTV_MCP_TOOL_MAP.get('opentv_batch_build_workflow')!.handler({
      projectId: project.id, nodes: [{ type: 'video', model }],
    }, deps);
    assert.ok(Array.isArray(result.addedNodes));
    const [node] = result.addedNodes;
    assert.equal(node.data.model, model);
    assert.ok(Array.isArray(result.blockedNodes));
    assert.deepEqual(result.blockedNodes.map(n => n.nodeId), [node.id]);
    assert.match(result.blockedNodes[0].reason, /mode/);
    assert.equal(state.chats + state.atlas, 0);
  });
}

test('native graph tools preserve specialized modes and still bind a matching preset', async t => {
  const { runtime, project, store, state, signIn } = await fixture(t);
  state.media = [magi, banana, { model: 'lipsync-v3', kind: 'video' }];
  await signIn();
  const session = await runtime.createSession(project.id);
  const model = 'minimax/h3-developer/image-to-video';
  const modes = ['lipsync', 'lip-sync', 'lip_sync', 'upscale', 'video-upscale', 'video_upscale', 'extend', 'video-extend', 'video_extend'];
  const result = await runtime.executeNativeTool(session, 'batch_build_workflow', {
    nodes: [
      ...modes.map(mode => ({ type: 'video', model, mode })),
      { type: 'image', model: 'atlascloud/image-upscaler' },
      { type: 'video', model: 'alibaba/happywan/video-extend' },
      { type: 'video', model: 'sync/lipsync-v3' },
    ],
  }) as { blockedNodes: { nodeId: string }[] };
  const { nodes } = await store.getCanvas(project.id);
  assert.deepEqual(nodes.slice(0, modes.length).map(n => n.data.mode), modes);
  assert.deepEqual(nodes.map(n => n.data.model), [
    ...modes.map(() => model), 'atlascloud/image-upscaler', 'alibaba/happywan/video-extend', 'opendesign:lipsync-v3',
  ]);
  assert.deepEqual(result.blockedNodes.map(n => n.nodeId), nodes.slice(0, -1).map(n => n.id));
  const single = await runtime.executeNativeTool(session, 'add_node', {
    type: 'video', model, mode: 'upscale',
  }) as { addedNode: { id: string; model: string }; blockedNodes: { nodeId: string }[] };
  assert.equal(single.addedNode.model, model);
  assert.equal(single.blockedNodes[0].nodeId, single.addedNode.id);
});

test('Super Agent omits disabled account models before limiting the tool and prompt catalogs', async t => {
  const { runtime, project, providers, state, signIn } = await fixture(t);
  const disabled = Array.from({ length: 36 }, (_, i) => ({
    model: 'disabled-voice-' + i, kind: 'audio_speech', available: false,
  }));
  state.media = [...disabled, { model: 'minimax-tts', kind: 'audio_speech' }];
  await signIn();
  await providers.upsertProvider({ id: 'atlascloud', enabled: false });
  const session = await runtime.createSession(project.id);
  const listed = await runtime.executeNativeTool(session, 'list_models', { modality: 'audio' }) as { id: string }[];
  const generate = t.mock.method(providers, 'generateText');
  await runtime.sendMessage(project.id, session.id, { content: 'List available voices' });
  const prompt = generate.mock.calls[0].arguments[0].messages.find(m => m.role === 'system')?.content ?? '';
  assert.deepEqual(listed.map(m => m.id), ['opendesign:minimax-tts']);
  assert.match(prompt, /opendesign:minimax-tts/);
  assert.doesNotMatch(prompt, /disabled-voice-/);
});

test('Super Agent leaves an omitted audio model open for a music-only account', async t => {
  const { runtime, project, state, signIn } = await fixture(t);
  state.media = [{ model: 'minimax-music', kind: 'audio_music' }];
  await signIn();
  const session = await runtime.createSession(project.id);
  const result = await runtime.executeNativeTool(session, 'create_canvas_node', {
    type: 'audio', title: 'Score',
  }) as { model?: string; blockedNodes?: unknown[] };
  assert.equal(result.model, 'opendesign:minimax-music');
  assert.equal(result.blockedNodes, undefined);
});

test('Super Agent creation routes account models, reports blocked nodes and respects compatible defaults', async t => {
  const { runtime, project, store, providers, state, signIn, apiUrl, configureAtlas } = await fixture(t);
  state.media = [magi, { model: 'elevenlabs-v3', kind: 'audio_speech' }, { model: 'minimax-tts', kind: 'audio_speech' }];
  await providers.updateUserSettings({ defaultModels: { audio: 'opendesign:minimax-tts' } });
  await signIn();
  await providers.upsertProvider({ id: 'atlascloud', enabled: false });
  const session = await runtime.createSession(project.id);
  type Report = { blockedNodes?: { nodeId: string; modality: string }[] };
  const create = (type: string, options: Record<string, string> = {}) =>
    runtime.executeNativeTool(session, 'create_canvas_node', { type, title: type, prompt: 'Scene', ...options }) as
      Promise<Report & { nodeId: string; model?: string }>;
  for (const type of ['text', 'script', 'director']) {
    assert.equal((await create(type)).model, 'opendesign:one');
  }
  assert.equal((await create('video')).model, 'opendesign:magi-2');
  const seedance = 'doubao-seedance-2-5-flash-261115';
  assert.equal((await create('video', { model: seedance })).model, seedance);
  const audio = await create('audio');
  assert.equal(audio.model, 'opendesign:minimax-tts');
  assert.equal(audio.blockedNodes, undefined);
  const saved = (await store.getCanvas(project.id)).nodes.find(n => n.id === audio.nodeId);
  assert.equal(saved?.data.providerId, 'opendesign-account');
  assert.equal((await providers.resolveModel(saved?.data.model, 'audio', saved?.data.providerId)).model.id, audio.model);
  assert.equal((await create('audio', { model: 'opendesign:elevenlabs-v3' })).model, 'opendesign:elevenlabs-v3');
  const image = await create('image');
  assert.equal(image.blockedNodes?.[0].nodeId, image.nodeId);
  await assert.rejects(providers.resolveModel(image.model, 'image'), NoAccountModelError);
  const lip = await create('video', { model: 'veed/lipsync' });
  assert.equal(lip.model, 'veed/lipsync');
  assert.equal(lip.blockedNodes?.[0].nodeId, lip.nodeId);
  for (const mode of ['lip_sync', 'image-upscale', 'image_upscale']) {
    const node = await create(mode === 'lip_sync' ? 'video' : 'image', { mode });
    assert.equal(node.model, undefined);
    assert.equal(node.blockedNodes?.[0].nodeId, node.nodeId);
  }
  await providers.upsertProvider({
    id: 'byok', enabled: true, baseUrl: apiUrl + '/byok', apiKey: randomUUID(), defaultImageModel: 'gpt-image-1',
  });
  const compatible = await create('image');
  assert.equal(compatible.blockedNodes, undefined);
  assert.equal((await providers.resolveModel(compatible.model, 'image')).provider.id, 'byok');
  const template = await runtime.executeNativeTool(session, 'instantiate_template', {
    templateId: 'tpl-digital-human-lipsync',
  }) as Report & { canvasId: string };
  const { nodes } = await store.getCanvas(project.id, template.canvasId);
  const sync = nodes.find(n => n.data.mode === 'lipsync');
  assert.equal(sync?.data.model, 'veed/lipsync');
  assert.ok(template.blockedNodes?.some(n => n.nodeId === sync?.id));
  assert.ok(nodes.every(n => n.data.status === 'idle'));
  await configureAtlas(true);
  assert.equal((await create('audio')).model, DEFAULT_MODEL_BY_MODALITY.audio);
  assert.equal(state.chats + state.atlas, 0);
});

test('MCP graph creation binds account models, reports blocked nodes and never starts generation', async t => {
  const { providers, project, store, state, signIn } = await fixture(t);
  state.media = [magi];
  state.models = [];
  await signIn();
  const deps = { projectStore: store, providers, executor: new WorkflowExecutor(store, createWorkflowProviderAdapter(providers)) };
  const result = await OPENTV_MCP_TOOL_MAP.get('opentv_batch_build_workflow')!.handler({
    projectId: project.id,
    nodes: [
      { type: 'text', label: 'Plain' },
      { type: 'script', label: 'Script', model: presets.text },
      { type: 'image', label: 'Frame', model: presets.image },
      { type: 'video', model: 'minimax/h3-developer/image-to-video' },
      { type: 'video', model: presets.video },
      { type: 'video', model: 'local/h3' },
    ],
  }, deps);
  assert.ok(Array.isArray(result.blockedNodes));
  assert.ok(Array.isArray(result.addedNodes));
  assert.deepEqual(result.blockedNodes.map(n => n.label), ['Script', 'Frame']);
  assert.deepEqual(result.addedNodes.slice(3).map(n => n.data.model),
    ['opendesign:magi-2', 'opendesign:magi-2', 'local/h3']);
  assert.ok(result.addedNodes.every(n => n.data.status === 'idle'));
  assert.equal(state.chats + state.atlas, 0);
});

test('browser: account recovery on H3 vs HappyWan, disabled Atlas text nodes and Cyber Changan', async t => {
  const executablePath = process.env.CHROME_PATH;
  const screenshots = process.env.OPENTV_SCREENSHOTS;
  if (!executablePath || !existsSync(executablePath) || !existsSync('web/dist/index.html')) {
    return t.skip('Requires npm run build and CHROME_PATH');
  }
  const browser = await puppeteer.launch({ executablePath, args: ['--no-sandbox', '--accept-lang=zh-CN,zh', '--disable-gpu'] });
  t.after(async () => { await browser.close(); });
  const { state, home, signIn, providers, store, project, canvas } = await fixture(t);
  state.models = Array.from({ length: 16 }, (_, i) => i ? { id: 'other-' + i } : firstModel);
  state.media = [magi];
  await signIn();
  const studio = await createStudio({
    projectsDir: store.projectsRoot, configPath: providers.configPath,
    templatesPath: path.join(home, 'templates.json'), enableWatcher: false,
  });
  t.after(async () => { await studio.close(); });
  const { url } = await studio.listen(0, '127.0.0.1');
  const page = await browser.newPage();
  await page.setViewport({ width: 1500, height: 960 });
  page.setDefaultTimeout(12_000);
  await page.setRequestInterception(true);
  page.on('request', request => new URL(request.url()).origin === new URL(url).origin ? request.continue() : request.abort());
  const capture = async (name: string) => {
    if (screenshots) {
      await mkdir(screenshots, { recursive: true });
      await page.screenshot({ path: path.join(screenshots, name + '.png') as `${string}.png` });
    }
  };
  const open = async (projectId: string, canvasId: string) => {
    await page.goto(`${url}/projects/${projectId}/canvas/${canvasId}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.react-flow__node');
  };
  await page.goto(url);
  const instantiate = (id: string) => page.evaluate(async templateId => {
    const response = await fetch('/api/projects/from-template', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ templateId }),
    });
    return response.json();
  }, id);
  const run = async () => {
    // Selecting a blocked node animates fitView. The dock can move between
    // Puppeteer's coordinate lookup and mouse dispatch, losing the click.
    await page.focus('[data-testid="dock-run-btn"]');
    const [response] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/run')),
      page.keyboard.press('Enter'),
    ]);
    return response;
  };
  const ab = await instantiate('tpl-ab-compare-h3-happywan');
  const videos = ab.canvas.nodes.filter((n: { type: string }) => n.type === 'video');
  assert.notEqual(videos[0].data.model, videos[1].data.model);
  await open(ab.project.id, ab.canvas.id);
  const blocked = '[data-testid="blocked-nodes"] button';
  const banner = '[data-testid="dock-model-unavailable-banner"]';
  await page.waitForSelector(blocked);
  await page.click(blocked);
  await page.waitForSelector(banner);
  assert.equal((await page.$$(banner + ' button')).length, 2);
  const response = await run();
  assert.equal(response.status(), 400);
  const error = await response.json();
  assert.equal(error.code, 'no_account_model_for_modality');
  assert.equal(error.modality, 'image');
  assert.equal(error.billing, undefined);
  await page.waitForFunction(() => document.querySelector('.react-flow__node.selected')?.textContent?.includes('OpenDesign'));
  await capture('7080-keyframe');
  await page.focus(banner + ' button:first-child');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.otv-dock-popover');
  await page.keyboard.press('Escape');

  await providers.upsertProvider({ id: 'atlascloud', kind: 'atlascloud', enabled: false });
  for (const [index, type] of (['script', 'director', 'text'] as const).entries()) {
    const { node } = await store.addNode(project.id, canvas.id, {
      type, position: { x: index * 360, y: 100 },
      data: { label: type, prompt: 'Scene', model: presets.text, providerId: 'atlascloud', autoCreateWorkflow: false },
    });
    await open(project.id, canvas.id);
    const selector = `.react-flow__node[data-id="${node.id}"]`;
    await page.waitForSelector(selector, { visible: true });
    // The initial fit-to-canvas animation can also move the node under the pointer.
    await page.$eval(selector, node => (node as HTMLElement).click());
    await page.waitForSelector('[data-testid="dock-run-btn"]');
    const result = await (await run()).json();
    assert.equal(result.node.data.takeHistory.at(-1).modelId, 'opendesign:one');
    await capture('7088-' + type);
  }
  assert.equal(state.chats, 3);
  state.models = [];
  await signIn();
  const presenter = await instantiate('tpl-digital-human-lipsync');
  await open(presenter.project.id, presenter.canvas.id);
  await page.waitForFunction(selector => Array.from(document.querySelectorAll(selector))
    .some(button => button.textContent?.includes('Lip-Sync')), {}, blocked);
  await page.evaluate(selector => {
    const button = Array.from(document.querySelectorAll<HTMLButtonElement>(selector))
      .find(item => item.textContent?.includes('Lip-Sync'));
    button?.click();
  }, blocked);
  await page.waitForSelector(banner);
  assert.match(await page.$eval(banner, el => el.textContent ?? ''), /模式匹配|matches this mode/);
  assert.equal((await page.$$(banner + ' button')).length, 2);
  await capture('7097-lipsync');
  const comic = await instantiate('tpl-comic-changan-16x9');
  assert.equal(comic.blockedNodes.length, 4);
  for (const node of comic.canvas.nodes) {
    assert.equal(node.data.status, 'idle');
    if (node.type === 'video') assert.equal(node.data.model, 'opendesign:magi-2');
  }
  await open(comic.project.id, comic.canvas.id);
  await page.waitForSelector(blocked);
  assert.equal((await page.$$(blocked)).length, 4);
  await capture('7097-changan');
  await page.click(blocked);
  await page.waitForSelector(banner);
  assert.equal((await page.$$(banner + ' button')).length, 2);
  await page.focus(banner + ' button:last-child');
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-testid="settings-nav-models"]');
  assert.equal(state.chats, 3);
  assert.equal(state.atlas, 0);
});
